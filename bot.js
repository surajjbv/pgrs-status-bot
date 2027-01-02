// pgrs-status-bot: checks government application statuses (the records in .env) and posts a digest per run time
// to a WhatsApp group (RTI requests in a message of their own). Captchas are read by the local model, so it runs unattended.
//   npm start · npm run login (link WhatsApp once) · npm start -- --only=ipgrs,emunicipal (record keys)
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError, expandHome, llm, ModelBusy, openWhatsApp, ROOT, runBot } from './kit.js';
import {
  alertsFor,
  dateStatus,
  digest,
  messages,
  RECORD_KEY,
  readCaptcha,
  records,
  restsUntil,
  rtiStatus,
  shortDay,
} from './rules.js';
import { ecourts, ekhata, emunicipal, ipgrs, pgrs, shortLink } from './sources.js';

// After the court site turns this Mac away, leave it alone this many days: each ask while it is refusing keeps it going.
const BLOCKED_REST_DAYS = 7;
const rti = ({ rec, today }) => rtiStatus(rec, today);
const date = ({ rec, today }) => dateStatus(rec, today);
const RUN = { ipgrs, pgrs, emunicipal, ecourts, ekhata, rti, date };
// The record keys in .env (IPGRS_ID, PGRS2_ENABLED, …), so the kit passes them on; rules.js checks their names.
const envFile = path.join(ROOT, '.env');
const recordEnv = fs.existsSync(envFile)
  ? [...fs.readFileSync(envFile, 'utf8').matchAll(/^\s*([A-Z][A-Z0-9_]*)\s*=/gm)]
      .map((m) => m[1])
      .filter((k) => RECORD_KEY.test(k))
  : [];

runBot({
  name: 'pgrs-status-bot',
  defaults: {
    runTimes: ['20:00'], // once a day, with school-reminder-bot's message
    whatsappDir: 'data', // folder holding wa-auth/ (the linked WhatsApp login); can be shared with other bots
    captchaTries: 8, // per site; a wrong read just costs a new captcha
    debugCaptcha: false, // save each captcha with the model's reading in data/
    ekhataHolidays: [], // 'yyyy-mm-dd' Karnataka holidays, not working days for the e-Khata objection period
    ecourtsEveryDays: 3, // eCourts refuses daily visitors: ask it at most this often, show the last result in between
    alertDays: [7, 3, 1], // warn this many days before an RTI appeal, court hearing, e-Khata objection date or DATE_ record
    shortLinks: true, // TinyURL links in the message (each URL is sent to tinyurl.com once); false: full links
  },
  env: ['GROUP_NAME'],
  optionalEnv: recordEnv,
  importJson: (state, store) => {
    for (const [key, result] of Object.entries(state)) store.set(`site:${key}`, result);
  },
  async main({ cfg, env, store, log, args }) {
    const waDir = path.resolve(ROOT, expandHome(cfg.whatsappDir));
    const whatsapp = (login = false) => openWhatsApp({ dir: waDir, chromePath: cfg.chromePath, login });
    if (args.includes('--login')) {
      const wa = await whatsapp(true);
      try {
        await wa.findGroup(env.GROUP_NAME);
        log.done(`linked; group "${env.GROUP_NAME}" found`);
      } finally {
        await wa.close();
      }
      return;
    }
    if (!fs.existsSync(path.join(waDir, 'wa-auth'))) throw new Error('WhatsApp not linked yet: run `npm run login`');
    const slot = process.env.BOT_SLOT; // set by the scheduler
    if (slot && store.get('sentSlot') === slot) return log.info(`already sent for ${slot}`);

    // collect: all enabled records at once (the model takes 2 requests in parallel); one failing doesn't stop the others
    const { list, problems } = records(env);
    if (problems.length) throw new ConfigError(`.env: ${problems.join('; ')} (see .env.example)`);
    const only = args
      .find((a) => a.startsWith('--only='))
      ?.slice(7)
      .split(',');
    const unknown = only?.filter((k) => !list.some((s) => s.key === k)) ?? [];
    if (unknown.length) throw new ConfigError(`--only: no record ${unknown.join(', ')} in .env`);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: cfg.timezone }); // yyyy-mm-dd
    const passed = (s) => {
      try {
        return s.kind === 'date' && dateStatus(s.fields, today).over;
      } catch {
        return false; // a wrong date is shown in the message
      }
    };
    const sites = list.filter((s) => (only ? only.includes(s.key) : s.enabled) && !passed(s));
    const past = list.filter((s) => s.enabled && passed(s)).map((s) => s.key);
    if (past.length) log.info(`date passed, left out (remove from .env): ${past.join(', ')}`);
    const off = list.filter((s) => !s.enabled).map((s) => s.key);
    if (off.length && !only) log.info(`disabled in .env: ${off.join(', ')}`);
    if (!sites.length) throw new ConfigError('.env: no records to check (all disabled, or none set; see .env.example)');
    // the last sent results; not if the .env key now names another application
    const sameNumber = (s, r) => (r && (r.number ?? s.number) === s.number ? r : undefined);
    const prev = Object.fromEntries(sites.map((s) => [s.key, sameNumber(s, store.get(`site:${s.key}`))]));
    // without asking the site: what an earlier try of this slot already got (WhatsApp may have failed after it), and
    // eCourts on its days of rest
    const kept = (slot && store.get('collected')) || {};
    const ready = {};
    for (const s of sites) {
      const got =
        kept.slot === slot && s.kind !== 'rti' && s.kind !== 'date' ? sameNumber(s, kept.results?.[s.key]) : undefined;
      if (got && !got.error) ready[s.key] = got;
      else if (s.kind === 'ecourts' && !only) {
        const visit = sameNumber(s, store.get(`visit:${s.key}`));
        const next = restsUntil(visit, cfg.ecourtsEveryDays, today);
        if (!next) continue;
        const again = `next check ${shortDay(next)}`;
        ready[s.key] = visit.result // kept with the visit: it may not have been sent yet
          ? { ...visit.result, note: `🕒 Checked ${shortDay(visit.day)}, ${again}` }
          : { error: `turned away on ${visit.day}, ${again}`, note: `🕒 The site refused the bot; ${again}` };
        log.info(`${s.key}: not asked today, ${again}`);
      }
    }
    if (sites.some((s) => s.captcha && !ready[s.key])) await llm.acquire(); // no model now: retry the whole run later (exit 75)
    const read = (img, len) => readCaptcha(img, len, llm.ask);
    const results = Object.fromEntries(
      await Promise.all(
        sites.map(async (site) => {
          if (ready[site.key]) return [site.key, ready[site.key]];
          // rest: days before the next ask (a refused visit rests longer; asking again is what keeps the refusal going)
          const visited = (result, rest) =>
            site.kind === 'ecourts' &&
            store.set(`visit:${site.key}`, { day: today, number: site.number, result, rest });
          try {
            const got = await RUN[site.kind]({
              rec: site.fields,
              key: site.key,
              prev: prev[site.key],
              today,
              cfg,
              log,
              read,
            });
            const r = { ...got, at: today, number: site.number };
            visited(r);
            log.info(`${site.key}: ${r.status}`);
            return [site.key, r];
          } catch (err) {
            if (err instanceof ModelBusy) throw err;
            if (err.blocked) visited(null, BLOCKED_REST_DAYS);
            log.warn(`${site.key}: FAILED ${err.message}`);
            return [site.key, { error: err.message }];
          }
        }),
      ),
    );
    llm.release(); // free the memory before WhatsApp starts its browser

    // decide: each record's link, shortened once and kept (a failed shortening is retried next run)
    if (cfg.shortLinks)
      for (const s of sites.filter((x) => x.url)) {
        s.link = store.get(`link:${s.url}`) ?? (await shortLink(s.url));
        if (s.link) store.set(`link:${s.url}`, s.link);
        else log.warn(`${s.key}: no short link (TinyURL unreachable); sending the full one`);
      }
    const model = llm.usage().calls ? llm.label(cfg.model) : kept.slot === slot ? (kept.model ?? null) : null;
    if (slot) store.set('collected', { slot, model, results });
    // a retry of the same slot skips a message that already went out
    const out = messages(sites).filter((m) => !slot || store.get(`sentSlot:${m.id}`) !== slot);
    for (const m of out) {
      m.alerts = m.sites.flatMap((s) => {
        const id = (what) => `warned:${s.key}:${s.number}:${what}`;
        return alertsFor(s, results[s.key], prev[s.key], today, cfg.alertDays, (what) => store.get(id(what))).map(
          (a) => ({ ...a, id: id(a.what) }),
        );
      });
      const reader = m.sites.some((s) => s.captcha) ? model : null;
      m.text = digest(m.title, m.sites, prev, results, reader, cfg.timezone, new Date(), m.alerts);
      log.box(`sending to "${env.GROUP_NAME}"`, m.text);
    }

    // act
    const wa = await whatsapp();
    try {
      const group = await wa.findGroup(env.GROUP_NAME);
      for (const m of out) {
        await wa.send(group, m.text);
        for (const s of m.sites) if (!results[s.key].error) store.set(`site:${s.key}`, results[s.key]);
        for (const a of m.alerts) store.set(a.id, { date: a.date, step: a.step });
        if (slot) store.set(`sentSlot:${m.id}`, slot);
      }
      log.done(`sent to "${env.GROUP_NAME}"`);
    } finally {
      await wa.close();
    }
    if (slot) store.set('sentSlot', slot);
  },
});
