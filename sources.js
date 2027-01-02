// The sites. Each takes one record's .env fields (`rec`: ID, MOBILE, …), its `key` and last sent result `prev`, and returns { short, status, history[],
// latest[] }: history oldest first, latest = the newest update's lines in full. `read(img, len)` reads a captcha.
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { clip, dayText, ddmmyyyy, nice, who, workingDaysAfter } from './rules.js';

const flat = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();
/** The newest update's lines as the site words them; empty ones dropped. `field`: a labelled line, '' if empty. */
const lines = (...xs) => xs.map(flat).filter(Boolean);
const field = (label, v) => (flat(v) ? `${label}: ${flat(v)}` : '');

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** fetch with a cookie jar (IPGRS ties its captcha to the session); `form` makes it an XHR-style POST. */
function session() {
  const jar = new Map();
  return async (url, form) => {
    const r = await fetch(url, {
      method: form ? 'POST' : 'GET',
      body: form && new URLSearchParams(form),
      signal: AbortSignal.timeout(60000),
      headers: {
        'user-agent': UA,
        cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(form && { 'x-requested-with': 'XMLHttpRequest' }),
      },
    });
    for (const c of r.headers.getSetCookie()) {
      const kv = c.split(';')[0],
        i = kv.indexOf('=');
      jar.set(kv.slice(0, i).trim(), kv.slice(i + 1));
    }
    if (!r.ok) throw new Error(`${new URL(url).host}${new URL(url).pathname}: HTTP ${r.status}`);
    return r;
  };
}

/** Karnataka IPGRS: captcha + registered mobile, JSON API. */
export async function ipgrs({ rec, cfg, read }) {
  const H = 'https://ipgrs.karnataka.gov.in',
    id = rec.ID,
    s = session();
  await s(`${H}/Grievance/GetGrievanceStatus?grievanceId=${id}`);
  let d,
    last = 'captcha not read';
  for (let i = 0; i < cfg.captchaTries && !d; i++) {
    // a wrong read just costs a new captcha
    const cap = await read(
      Buffer.from(await (await s(`${H}/Home/GetGrievanceStatusCaptchaImage?t=${Date.now()}`)).arrayBuffer()),
      5,
    );
    if (!cap) continue;
    const r = await (
      await s(`${H}/Grievance/VerifyGrievanceStatus`, {
        GrievanceId: id,
        MobileOrEmail: rec.MOBILE,
        Captcha: cap,
      })
    ).json();
    if (r.success) d = r.data;
    else last = r.message;
  }
  if (!d) throw new Error(`not accepted after ${cfg.captchaTries} tries: ${last}`);
  if (!d.Status) throw new Error('no status in the reply (API changed?)');
  const hist = (await (await s(`${H}/Grievance/GetGrievanceStatusHistory`, { GrievanceId: id })).json()).data ?? [];
  return {
    short: nice(d.Status),
    status: `${d.Status}${d.PendencyDetails ? ` — pending with ${d.PendencyDetails}` : ''}`,
    history: hist.map((h) => `${h.When}: ${h.Description}${h.Remarks ? ` — “${clip(h.Remarks)}”` : ''}`),
    latest: hist.length ? lines(hist.at(-1).When, hist.at(-1).Description, field('Remarks', hist.at(-1).Remarks)) : [],
  };
}

/** AP PGRS: an ASP.NET postback that only works from a real browser page. */
export async function pgrs({ rec, key, cfg, log, read }) {
  let browser, page;
  try {
    // After one wrong captcha the site answers HTTP 500 to everything else from that browser
    // (even new private windows), so every try starts a new Chrome.
    const openForm = async () => {
      // the way a person gets there: home page, then "Check grievance status"
      await browser?.close().catch(() => {});
      browser = await puppeteer.launch({ headless: true, executablePath: cfg.chromePath, args: ['--no-first-run'] });
      page = await browser.newPage();
      await page.setUserAgent(UA);
      await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 2 }); // sharper captcha screenshot for the model
      await page.goto('https://pgrs.ap.gov.in/', { waitUntil: 'load', timeout: 60000 });
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'load', timeout: 60000 }),
        page.click('a[href$="ApplicationStatus.aspx"]'),
      ]);
    };
    let ok = false,
      last = 'captcha not read';
    for (let i = 0; i < cfg.captchaTries && !ok; i++) {
      await openForm();
      const img = await page.waitForSelector('img[alt="Captcha"]', { timeout: 30000 });
      await page.waitForFunction((el) => el.complete && el.naturalWidth > 0, { timeout: 30000 }, img);
      const shown = Date.now();
      const shot = await img.screenshot();
      const cap = await read(shot, 6);
      if (cfg.debugCaptcha) fs.writeFileSync(path.join(cfg.data, `cap-${i}-${cap}.png`), shot);
      if (!cap) continue;
      await sleep(shown + 8000 - Date.now()); // the site answers HTTP 500 to forms sent within a few seconds of loading
      await page.$eval(
        '#txtYsrNum',
        (el, v) => {
          el.value = v;
        },
        rec.ID,
      );
      await page.$eval(
        '#txtCaptcha',
        (el, v) => {
          el.value = v;
        },
        cap,
      );
      const [res] = await Promise.all([
        page.waitForNavigation({ waitUntil: 'load', timeout: 60000 }),
        page.click('#btnGetAppDetails'),
      ]);
      const msg = await page.$eval('#lblCaptchaMessage', (el) => el.innerText.trim()).catch(() => '');
      if (cfg.debugCaptcha) log.info(`pgrs try ${i + 1}: read "${cap}" -> HTTP ${res?.status()} ${msg}`);
      if (res?.status() >= 400) last = `HTTP ${res.status()}`;
      else if (msg) last = msg;
      else ok = true;
    }
    if (!ok) throw new Error(`not accepted after ${cfg.captchaTries} tries: ${last}`);
    const html = await page.content();
    fs.writeFileSync(path.join(cfg.data, `${key}-last.html`), html); // for checking the layout if parsing ever breaks
    // Detail values sit in an inline script ($("#id").text('…')) that the site fails to run; read them from there.
    const f = Object.fromEntries(
      [...html.matchAll(/\$\("#(\w+)"\)\.(?:text|html|append)\((['"])(.*?)\2\)/g)].map((m) => [m[1], m[3].trim()]),
    );
    if (!f.grievanceStatus) throw new Error(`no status on the result page (layout changed? see data/${key}-last.html)`);
    if (f.spnDocNum && f.spnDocNum.toUpperCase() !== rec.ID.toUpperCase())
      throw new Error(`the site answered for another grievance (${f.spnDocNum})`);
    const history = await page.$$eval('.timeline-content', (els) =>
      els.map((el) => {
        const t = (s) => s.replace(/\s+/g, ' ').trim();
        const part = (k) =>
          t(
            [...el.querySelectorAll('p')]
              .find((p) => p.innerText.trim().startsWith(k))
              ?.innerText.replace(/^[^:]*:/, '') ?? '',
          ).replace(/^-+$/, ''); // '-': nobody
        const note =
          [...el.querySelectorAll('.timeline_content p')]
            .map((p) => t(p.innerText))
            .find((x) => !/^(From|To|Action)\s*:/.test(x)) ?? '';
        return {
          date: t(
            el
              .querySelector('.timeline_bottom')
              ?.innerText.replace(/Download Document/, '')
              .replace(/^Date\s*:/, '') ?? '',
          ),
          from: part('From'),
          to: part('To'),
          action: part('Action'),
          note,
        };
      }),
    );
    const when = (d) => {
      const m = d.match(/(\d+)-(\d+)-(\d+) (\d+):(\d+):(\d+) ([AP]M)/);
      return m ? Date.UTC(m[3], m[2] - 1, m[1], (m[4] % 12) + (m[7] === 'PM' ? 12 : 0), m[5], m[6]) : 0;
    };
    history.sort((x, y) => when(x.date) - when(y.date));
    const latest = history.at(-1);
    return {
      short: nice(f.grievanceStatus),
      status: `${f.grievanceStatus}${latest?.to ? ` — with ${latest.to}` : ''}`,
      history: history.map(
        (h) => `${h.date}: ${h.action}${h.to ? ` → ${h.to}` : ''}${h.note ? ` — “${clip(h.note)}”` : ''}`,
      ),
      latest: latest
        ? lines(
            latest.date,
            field('Action', latest.action),
            field('From', latest.from),
            field('To', latest.to),
            latest.note,
          )
        : [],
    };
  } finally {
    await browser?.close().catch(() => {});
  }
}

/** AP eMunicipal property tax: public JSON API, no captcha. */
export async function emunicipal({ rec }) {
  const A = 'https://emunicipal.ap.gov.in/apiv1',
    ulb = rec.ULB_ID,
    app = rec.APP;
  // The site drops connections now and then ("fetch failed", HTTP 5xx): one more try after 20 s before giving up.
  const call = (p) => fetch(A + p, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(60000) });
  const get = async (p) => {
    let r = await call(p).catch(() => null);
    if (!r || r.status >= 500) {
      await sleep(20000);
      r = await call(p);
    }
    if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`);
    return (await r.json()).data;
  };
  const row = (
    await get(
      `/common/search-application?${new URLSearchParams({ ulbId: ulb, moduleName: 'Property Tax', applicationNumber: app })}`,
    )
  )?.rows?.find((r) => flat(r.application_number).toUpperCase() === app.toUpperCase());
  if (!row) throw new Error(`application ${app} not found`);
  if (!row.status) throw new Error('no status in the reply (API changed?)');
  const wf = (await get(`/property-tax/workflow-history-by-application/${ulb}/${encodeURIComponent(app)}`)) ?? []; // newest first
  return {
    short: nice(row.status),
    status: `${row.status}${wf[0]?.nextaction ? ` — next: ${wf[0].nextaction}` : ''}${row.owner_name ? ` (with ${row.owner_name})` : ''}`,
    history: wf
      .toReversed()
      .map((w) => `${w.date_txt}: ${w.status} by ${who(w.updated_by)}${w.comments ? ` — “${clip(w.comments)}”` : ''}`),
    latest: wf[0]
      ? lines(
          wf[0].date_txt,
          wf[0].status,
          field('By', who(wf[0].updated_by)),
          field('Comments', wf[0].comments),
          field('Next', wf[0].nextaction),
        )
      : [],
  };
}

// e-Khata's mutation types, as the notices list writes them
const MUTATION = {
  ದಾನ: 'gift',
  'ಕ್ರಯ/Register Deed': 'sale',
  'ವಿಭಾಗ ಪತ್ರ': 'partition',
  'ಪೌತಿ ಖಾತೆ / ಪಿತ್ರಾರ್ಜಿತ': 'inheritance',
};
const EKHATA_ESCALATE = Date.UTC(2026, 11, 24); // no public notice by this day: call the CMC revenue section

/**
 * Karnataka e-Khata mutation (eAasthi's public pages, no login, no captcha): the ePID's status, and the public notice
 * for the mutation application once it is out. Its objections are open for 15 working days after the notice date.
 * The notices list is read page by page (ASP.NET postbacks, run inside the page), 25 rows a page.
 */
export async function ekhata({ rec, cfg, prev, today }) {
  const H = 'https://eaasthi.karnataka.gov.in/office';
  const holidays = new Set(cfg.ekhataHolidays ?? []);
  let browser;
  try {
    browser = await puppeteer.launch({ headless: true, executablePath: cfg.chromePath, args: ['--no-first-run'] });
    const page = await browser.newPage();
    await page.setUserAgent(UA);
    const navigated = () => page.waitForNavigation({ waitUntil: 'load', timeout: 60000 });
    // district, then ULB: each choice is a postback that reloads the page
    const place = async (url) => {
      await page.goto(url, { waitUntil: 'load', timeout: 60000 });
      await Promise.all([navigated(), page.select('#ContentPlaceHolder1_ddlDISTRICTCODE', rec.DISTRICT_ID)]);
      await Promise.all([navigated(), page.select('#ContentPlaceHolder1_ddlULBCODE', rec.ULB_ID)]);
    };

    // 1. the ePID's status: the line before "Designed By" on the result
    await place(`${H}/frmCheckStatusApplication.aspx`);
    await page.type('#ContentPlaceHolder1_txtPRopertyId', rec.EPID);
    await Promise.all([navigated(), page.click('#ContentPlaceHolder1_BtnSearch')]);
    const epid = await page.evaluate(() => {
      const t = document.body.innerText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      const i = t.findIndex((s) => s.startsWith('Designed By'));
      return i > 0 ? t[i - 1] : '';
    });
    if (!epid) throw new Error('no status on the ePID result (layout changed?)');

    // 2. the public notices of the ULB: every page, rows of [no, ePID, decision no, ward, block, owner, app:date, type, notice date, link]
    await place(`${H}/PublicReports/frmPublicNotices.aspx`);
    await Promise.all([navigated(), page.click('#ContentPlaceHolder1_BtnSearch')]);
    const notices = await page.evaluate(async () => {
      const rowsOf = (root) =>
        [...root.querySelectorAll('table tr')]
          .map((tr) => [...tr.children].map((td) => td.textContent.replace(/\s+/g, ' ').trim()))
          .filter((r) => /^\d+$/.test(r[0] ?? '') && /^\d+:/.test(r[6] ?? ''));
      const fd = new FormData(document.forms[0]);
      fd.set('__EVENTTARGET', 'ctl00$ContentPlaceHolder1$GrdNotice');
      let all = rowsOf(document);
      for (let p = 2; p <= 100; p++) {
        fd.set('__EVENTARGUMENT', `Page$${p}`);
        const res = await fetch(location.href, { method: 'POST', body: fd, credentials: 'same-origin' });
        if (!res.ok) throw new Error(`public notices page ${p}: HTTP ${res.status}`); // not "no more pages"
        const html = await res.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const rows = rowsOf(doc);
        if (!rows.length) break;
        all = all.concat(rows);
        for (const id of ['__VIEWSTATE', '__VIEWSTATEGENERATOR', '__EVENTVALIDATION']) {
          const v = doc.getElementById(id)?.value;
          if (v !== undefined) fd.set(id, v);
        }
      }
      return all;
    });

    if (!notices.length) throw new Error('no rows in the public notices list (layout changed?)');
    const row = notices.find((r) => r[6].startsWith(`${rec.APP}:`)) ?? notices.find((r) => r[1] === rec.EPID);
    const notice = row && { date: row[8], app: row[6].match(/^(\d+):/)[1], mutation: MUTATION[row[7]] ?? row[7] };
    return ekhataResult({ epid, notice, checked: notices.length, rec, prev, today, holidays });
  } finally {
    await browser?.close().catch(() => {});
  }
}

/**
 * The e-Khata result from what the pages showed. `notice`: { date, app, mutation } or undefined; once seen it is kept from
 * `prev` (the last sent result) if it leaves the list, so that never reads as "notice not out". `today`: 'yyyy-mm-dd'.
 */
export function ekhataResult({ epid, notice, checked, rec, prev, today, holidays }) {
  const now = Date.parse(`${today}T00:00:00Z`);
  if (!notice) {
    const m = prev?.history?.at(-1)?.match(/^(.+?): Public notice for (\d+) \((.*)\); objections/);
    if (m) notice = { date: m[1], app: m[2], mutation: m[3] };
  }
  if (!notice) {
    const alert = now >= EKHATA_ESCALATE ? ' · ⚠️ no notice yet: call CMC revenue section (7259585959)' : '';
    return {
      short: `${epid} · notice not out${alert}`,
      // no count of notices here: it changes daily and would read as a change
      status: `${epid} · public notice for ${rec.APP} not published yet${alert}`,
      history: [],
      latest: [`Public notices checked: ${checked}, none for ${rec.APP} or ePID ${rec.EPID}`],
    };
  }
  const { date, app, mutation } = notice;
  const noticeDay = ddmmyyyy(date);
  if (!noticeDay) throw new Error(`no date on the public notice ("${clip(date, 40)}")`);
  const end = workingDaysAfter(noticeDay, 15, holidays);
  const period = `objections ${now > end.getTime() ? 'closed' : 'till'} ${dayText(end)}`;
  // no decision 10 working days after the notice ended, while the ePID still shows its status as available
  const late = now > workingDaysAfter(end, 10, holidays).getTime() && /available/i.test(epid);
  const alert = late ? ` · ⚠️ no decision: call CMC revenue section (7259585959), quote ${app}` : '';
  return {
    short: `${epid} · ${period}${alert}`,
    status: `${epid} · notice ${date} (${mutation}, app ${app}), ${period}${alert}`,
    deadlines: [{ what: 'last day for objections', date: end.toISOString().slice(0, 10) }],
    history: [`${date}: Public notice for ${app} (${mutation}); objections till ${dayText(end)}`],
    latest: [
      `Notice created ${date}`,
      `Application ${app}, ${mutation}`,
      `${period[0].toUpperCase()}${period.slice(1)} (15 working days)`,
    ],
  };
}

/** 'dd-mm-yyyy' or '19th February 2027' (both on the case page) -> Date, or null. */
function courtDate(d) {
  const m = String(d ?? '').match(/(\d{1,2})(?:st|nd|rd|th)? ([A-Za-z]+) (\d{4})/);
  const t = m ? new Date(`${m[1]} ${m[2]} ${m[3]} UTC`) : ddmmyyyy(d);
  return t && !Number.isNaN(t.getTime()) ? t : null;
}
/** The same -> 'Wed 16 Dec 2026' ('' if not a date). */
export const courtDay = (d) => {
  const t = courtDate(d);
  return t ? dayText(t) : '';
};

/** The site refused this Mac for now; `blocked` makes the bot leave it alone for some days. */
const turnedAway = (why) =>
  Object.assign(new Error(`the site is turning this Mac away for now (${why})`), { blocked: true });

/** The court case from its page: `label` (lower-case label -> value), `rows` (history, newest first), `business` text. */
export function courtResult({ label, rows }, business) {
  const history = rows.toReversed().map(([judge, held, next, purpose]) => ({ judge, held, next, purpose })); // oldest first
  const lastHearing = history.at(-1);
  const did = flat(business.match(/Business\s*:?\s*([\s\S]*?)(?:\n\s*Next (?:Purpose|Hearing|Date)|$)/i)?.[1]);
  const how = flat(label['nature of disposal']);
  const disposed = !!how || /disposed/i.test(label['case status'] ?? '');
  const nextRaw = lastHearing?.next || label['next hearing date'] || '';
  const next = disposed ? '' : courtDay(nextRaw) || flat(nextRaw);
  const stage = label['case stage'] || lastHearing?.purpose || '';
  if (!disposed && !next && !stage)
    throw new Error('no case status on the page (layout changed? see data/ecourts-last.html)');
  const end = `Disposed${how ? `: ${how}` : ''}${label['decision date'] ? ` (${flat(label['decision date'])})` : ''}`;
  const heldDay = courtDay(lastHearing?.held);
  const nextDay = next && courtDate(nextRaw);
  return {
    short: disposed ? `⚖️ ${end}` : next ? `📅 Next: ${next}${stage ? ` · ${nice(stage)}` : ''}` : nice(stage),
    status: [
      disposed && end,
      next && `Next date ${next}`,
      !disposed && stage && `Stage ${stage}`,
      label['court number and judge'] && `Court ${label['court number and judge']}`,
    ]
      .filter(Boolean)
      .join(' · '),
    deadlines: nextDay ? [{ what: 'court hearing', date: nextDay.toISOString().slice(0, 10) }] : [],
    history: history.map((h) => `${h.held}: ${h.purpose} (next ${h.next})`),
    recap: lastHearing
      ? clip(`Last date ${heldDay.replace(/ \d{4}$/, '')}: ${did || nice(lastHearing.purpose)}`, 140)
      : '',
    latest: lastHearing
      ? lines(
          `Hearing on ${heldDay || lastHearing.held}`,
          field('Judge', lastHearing.judge),
          field('Purpose', lastHearing.purpose),
          field('Business', did || business),
          field('Next date', next),
        )
      : [],
  };
}

/**
 * eCourts (district courts) by CNR number: the site's own page in headless Chrome (its search needs an in-page token),
 * a 6-character captcha, then the case history and the last hearing's "business" (what was done that day).
 * Result: short = the next date to attend; recap = the last hearing in brief; latest = the last hearing in full.
 */
export async function ecourts({ rec, cfg, log, read }) {
  const HOME = 'https://services.ecourts.gov.in/ecourtindia_v6/';
  let browser, page;
  try {
    let ok = false,
      last = 'captcha not read';
    for (let i = 0; i < cfg.captchaTries && !ok; i++) {
      // a new Chrome per try: after a wrong captcha the page's token is spent
      await browser?.close().catch(() => {});
      // The real Chrome's own user agent (headless says "HeadlessChrome"; the client hints already match this Chrome).
      // A hard-coded UA of another version looked like a bot to the site.
      browser = await puppeteer.launch({
        headless: true,
        executablePath: cfg.chromePath,
        args: ['--no-first-run', '--disable-blink-features=AutomationControlled'],
      });
      page = await browser.newPage();
      await page.setUserAgent((await browser.userAgent()).replace('HeadlessChrome/', 'Chrome/'));
      await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 2 });
      const res = await page.goto(HOME, { waitUntil: 'networkidle2', timeout: 60000 });
      // The site turns a client away for a while (HTTP 405, "Search Page not Found") after a few lookups close
      // together; trying again only makes it longer, so give up at once and let the next run check.
      if (res?.status() === 405)
        throw turnedAway(`HTTP 405, ${clip(await page.evaluate(() => document.body.innerText), 60)}`);
      const img = await page.waitForSelector('#captcha_image', { timeout: 30000 }).catch(() => null);
      if (!img) throw turnedAway(clip(await page.evaluate(() => document.body.innerText), 80));
      await page.waitForFunction((el) => el.complete && el.naturalWidth > 0, { timeout: 30000 }, img);
      const shot = await img.screenshot();
      const cap = await read(shot, 6);
      if (cfg.debugCaptcha) fs.writeFileSync(path.join(cfg.data, `ecourts-cap-${i}-${cap}.png`), shot);
      if (!cap) continue;
      await page.$eval(
        '#cino',
        (el, v) => {
          el.value = v;
        },
        rec.CNR,
      );
      await page.$eval(
        '#fcaptcha_code',
        (el, v) => {
          el.value = v;
        },
        cap,
      );
      await page.click('#searchbtn');
      ok = await page
        .waitForSelector('#history_cnr .history_table', { timeout: 30000 })
        .then(() => true)
        .catch(() => false);
      if (!ok)
        last =
          flat(
            await page.evaluate(() =>
              [...document.querySelectorAll('#history_cnr, .alert-danger, #msg-danger')]
                .map((e) => e.innerText)
                .join(' '),
            ),
          ) || 'no case details (wrong captcha?)';
      if (cfg.debugCaptcha) log.info(`ecourts try ${i + 1}: read "${cap}" -> ${ok ? 'ok' : last}`);
    }
    if (!ok) throw new Error(`not accepted after ${cfg.captchaTries} tries: ${clip(last, 160)}`);
    fs.writeFileSync(path.join(cfg.data, 'ecourts-last.html'), await page.$eval('#history_cnr', (el) => el.innerHTML));
    const c = await page.$eval('#history_cnr', (root) => {
      const t = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
      const label = {};
      for (const tr of root.querySelectorAll('.case_details_table tr, .case_status_table tr')) {
        const cells = [...tr.querySelectorAll('td, th')].map((x) => t(x.innerText));
        for (let k = 0; k + 1 < cells.length; k += 2) if (cells[k]) label[cells[k].toLowerCase()] = cells[k + 1];
      }
      const rows = [...root.querySelectorAll('.history_table tr')]
        .map((tr) => [...tr.querySelectorAll('td')].map((x) => t(x.innerText)))
        .filter((r) => r.length >= 4 && /\d{2}-\d{2}-\d{4}/.test(r[1]));
      return { label, rows };
    });
    // what was done at the last hearing: its "Business on Date" link
    let business = '';
    const link = await page.$('.history_table a[onclick^="viewBusiness"]');
    if (link) {
      await link.evaluate((el) => el.click());
      business = await page
        .waitForFunction(() => document.querySelector('[id^="caseBusinessDiv"]:not(:empty)')?.innerText.trim(), {
          timeout: 30000,
        })
        .then((h) => h.jsonValue())
        .catch(() => '');
      if (business) fs.writeFileSync(path.join(cfg.data, 'ecourts-business.txt'), business);
    }
    return courtResult(c, business);
  } finally {
    await browser?.close().catch(() => {});
  }
}

/** A TinyURL for `url` (free, no key), or null if TinyURL can't be reached. The caller keeps it, so once per URL. */
export async function shortLink(url) {
  try {
    const r = await fetch(`https://tinyurl.com/api-create.php?${new URLSearchParams({ url })}`, {
      headers: { 'user-agent': UA },
      signal: AbortSignal.timeout(15000),
    });
    const t = (await r.text()).trim();
    return r.ok && /^https:\/\/tinyurl\.com\/\w+$/.test(t) ? t : null;
  } catch {
    return null;
  }
}
