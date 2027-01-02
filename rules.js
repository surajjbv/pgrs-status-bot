// Decisions and text, no I/O: the records to check (from .env), the captcha prompt, and the digest (one line per
// record with its number, latest update and link; a change adds what changed and, below, the update in full).
export const clip = (s, n = 280) => {
  s = String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
export const nice = (s) => {
  s = String(s ?? '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}; // 'InProcess' -> 'In process'
export const who = (s) => String(s ?? '').replace(/^[^:]*::/, ''); // '1234567::A B NAME' -> 'A B NAME'

/**
 * The kinds of record. A record is a group of .env keys `<PREFIX>[n]_<FIELD>`, e.g. IPGRS_ID or IPGRS2_ID for a
 * second grievance. `need`: required fields; `number`: the one shown in the message (the application/grievance
 * number). Every kind also takes TITLE, URL (the link in the message) and ENABLED.
 */
export const KINDS = {
  ipgrs: {
    prefix: 'IPGRS',
    title: 'KA Grievance',
    need: ['ID', 'MOBILE'],
    number: 'ID',
    captcha: true,
    url: (f) => `https://ipgrs.karnataka.gov.in/Grievance/GetGrievanceStatus?grievanceId=${f.ID}`,
  },
  pgrs: {
    prefix: 'PGRS',
    title: 'AP Grievance',
    need: ['ID'],
    number: 'ID',
    captcha: true,
    url: () => 'https://pgrs.ap.gov.in/ApplicationStatus.aspx',
  },
  emunicipal: {
    prefix: 'EMUN',
    title: 'Property Tax',
    need: ['ULB_ID', 'APP'],
    number: 'APP',
    captcha: false,
    url: () => 'https://emunicipal.ap.gov.in/services/property-tax/application-status',
  },
  ecourts: {
    prefix: 'ECOURTS',
    title: 'Court Case',
    need: ['CNR'],
    number: 'CNR',
    captcha: true,
    url: () => 'https://services.ecourts.gov.in/ecourtindia_v6/',
  },
  ekhata: {
    prefix: 'EKHATA',
    title: 'e-Khata mutation',
    need: ['DISTRICT_ID', 'ULB_ID', 'EPID', 'APP'],
    number: 'APP',
    captcha: false,
    url: () => 'https://eaasthi.karnataka.gov.in/office/frmCheckStatusApplication.aspx',
  },
  rti: {
    prefix: 'RTI',
    title: 'AP RTI',
    need: ['ID', 'FILED', 'STAGE'],
    also: ['CHECKED'], // optional: the day the owner last looked on the portal, if the stage was still the same
    number: 'ID',
    captcha: false,
    url: () => 'https://rtionline.ap.gov.in/',
  },
  date: {
    prefix: 'DATE',
    title: 'Date',
    need: ['ON', 'WHAT'],
    also: ['REF'], // optional: a reference number to show
    number: 'REF',
    captcha: false,
    url: () => '', // no site
  },
};
const COMMON = ['TITLE', 'URL', 'ENABLED'];
export const RECORD_KEY = /^(IPGRS|PGRS|EMUN|ECOURTS|EKHATA|RTI|DATE)(\d*)_([A-Z_]+)$/;

// Karnataka e-Khata: the public notice's objection period. A working day skips Sundays, the 2nd and 4th Saturdays
// and the holidays ('yyyy-mm-dd' in config.json: ekhataHolidays). Dates are UTC midnight.
const offDay = (d, holidays) => {
  const dow = d.getUTCDay(),
    dom = d.getUTCDate();
  if (dow === 0 || (dow === 6 && [2, 4].includes(Math.ceil(dom / 7)))) return true;
  return holidays.has(d.toISOString().slice(0, 10));
};
/** The date `n` working days after `from` (the day itself is not counted). */
export function workingDaysAfter(from, n, holidays = new Set()) {
  let d = from;
  for (let k = 0; k < n; ) {
    d = new Date(d.getTime() + 864e5);
    if (!offDay(d, holidays)) k++;
  }
  return d;
}
/** 'dd/mm/yyyy hh:mm:ss' (as e-Khata writes a notice's date) or 'dd-mm-yyyy' -> Date, or null (also for 31/02/…). */
export function ddmmyyyy(s) {
  const m = String(s ?? '').match(/(\d{1,2})([-/])(\d{1,2})\2(\d{4})/);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[4], m[3] - 1, +m[1]));
  return d.getUTCMonth() === m[3] - 1 && d.getUTCDate() === +m[1] ? d : null;
}
/** A Date -> 'Thu 24 Dec 2026'. */
export const dayText = (d) =>
  d
    .toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .replace(',', '');

/** A Date or 'yyyy-mm-dd' -> '24 Dec'. */
export const shortDay = (d) =>
  new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/**
 * An RTI request. Nothing is fetched (the AP portal needs a login, the Karnataka one a captcha): STAGE is what the owner
 * last saw there (`dd/mm/yyyy text`), and the legal dates are counted by hand-noted day. The text's first words decide:
 *   Closed, Second appeal → no count
 *   Replied               → first appeal within 30 days of the reply (STAGE's date = the day it came)
 *   First appeal          → order within 45 days of filing it (STAGE's date), then a second appeal within 90
 *   First appeal decided  → second appeal within 90 days of the order (STAGE's date)
 *   anything else         → reply within 30 days of FILED, else a first appeal within the next 30
 * The status changes (🔔) only with the stage or when a period ends; the days left are in the recap. `note` says the
 * stage is hand-noted, and asks for a look at the portal once it is a week old. `today`: 'yyyy-mm-dd'.
 */
export function rtiStatus({ FILED, STAGE, CHECKED }, today) {
  const filed = /^\d/.test(FILED ?? '') && ddmmyyyy(FILED),
    [, seenText, stage] = String(STAGE ?? '').match(/^\s*(\d\S*)\s+(\S.*?)\s*$/) ?? [],
    seen = ddmmyyyy(seenText);
  if (!filed || !seen) throw new Error('RTI_FILED needs dd/mm/yyyy, RTI_STAGE dd/mm/yyyy and a text');
  const now = new Date(`${today}T00:00:00Z`);
  if (filed > now || seen > now) throw new Error('RTI_FILED or RTI_STAGE has a date in the future (dd/mm/yyyy)');
  if (seen < filed) throw new Error('RTI_STAGE has a date before RTI_FILED (dd/mm/yyyy)');
  const plus = (d, n) => new Date(d.getTime() + n * 864e5);
  const left = (d) => Math.round((d - now) / 864e5);
  const days = (d) =>
    left(d) < 0
      ? `period over since ${dayText(d)}`
      : left(d) === 0
        ? 'today is the last day'
        : `${left(d)} day${left(d) === 1 ? '' : 's'} left`;
  const due = plus(filed, 30),
    appeal = plus(filed, 60),
    order = plus(seen, 45),
    second = plus(seen, 135);
  const over = /^(closed|second appeal)/i.test(stage);
  let short = stage,
    recap = '',
    last = null; // the last day to appeal, once an appeal is possible
  if (/^replied/i.test(stage)) {
    last = ['first appeal', plus(seen, 30)];
    recap = `First appeal, if the reply falls short: ${days(plus(seen, 30))}${left(plus(seen, 30)) >= 0 ? `, by ${dayText(plus(seen, 30))}` : ''}`;
  } else if (/^first appeal (decided|order)/i.test(stage)) {
    last = ['second appeal', plus(seen, 90)];
    recap = `Second appeal: ${days(last[1])}`;
  } else if (/^first appeal/i.test(stage)) {
    if (left(order) < 0) last = ['second appeal', second];
    [short, recap] =
      left(order) >= 0
        ? [`${stage} · order due ${dayText(order)}`, `Order: ${days(order)}`]
        : [`First appeal order overdue · second appeal by ${dayText(second)}`, `Second appeal: ${days(second)}`];
  } else if (!over) {
    if (left(due) < 0) last = ['first appeal', appeal];
    [short, recap] =
      left(due) >= 0
        ? [`${stage} · reply due ${dayText(due)}`, `Reply: ${days(due)}`]
        : left(appeal) >= 0
          ? [`Reply overdue · first appeal by ${dayText(appeal)}`, `First appeal: ${days(appeal)} · stage: ${stage}`]
          : ['Reply overdue · first appeal period over', `It ended on ${dayText(appeal)} · stage: ${stage}`];
  }
  const looked = ddmmyyyy(CHECKED);
  const noted = looked && looked > seen && looked <= now ? looked : seen;
  const age = -left(noted);
  return {
    short,
    status: short,
    history: [`Filed on ${dayText(filed)}`, `${dayText(seen)}: ${stage}`],
    recap,
    deadlines: last ? [{ what: `last day for the ${last[0]}`, date: last[1].toISOString().slice(0, 10) }] : [],
    note: over
      ? ''
      : age < 7
        ? `✍️ Stage noted by hand on ${shortDay(noted)}`
        : `✍️ Stage noted by hand ${age} days ago (${shortDay(noted)}): look on the portal and update it`,
    latest: [`Filed: ${dayText(filed)}`, `Stage: ${stage} (seen on the portal ${dayText(seen)}, noted by hand)`],
  };
}

/** A date of the owner's own (DATE_ON dd/mm/yyyy, DATE_WHAT): warned of like the others; `over` once it has passed. */
export function dateStatus({ ON, WHAT }, today) {
  const on = /^\d/.test(ON ?? '') && ddmmyyyy(ON);
  if (!on) throw new Error('DATE_ON needs dd/mm/yyyy');
  const date = on.toISOString().slice(0, 10);
  const left = Math.round((on - Date.parse(today)) / 864e5);
  const short = `${WHAT} · ${dayText(on)}`;
  return {
    short,
    status: short,
    history: [],
    recap: left === 0 ? 'Today' : `${left} day${left === 1 ? '' : 's'} left`,
    deadlines: [{ what: WHAT, date }],
    over: left < 0,
  };
}

/** The .env text with `key` set to `value` (quoted if it has a '#', which would start a comment); `after`: a key to follow if new. */
export function setEnv(text, key, value, after) {
  value = value.replace(/["\r\n]/g, ' ').trim();
  const line = `${key}=${value.includes('#') ? `"${value}"` : value}`;
  const at = (k) => new RegExp(`^[ \\t]*${k}[ \\t]*=.*$`, 'm');
  if (at(key).test(text)) return text.replace(at(key), () => line);
  if (after && at(after).test(text)) return text.replace(at(after), (m) => `${m}\n${line}`);
  return `${text.replace(/\n*$/, '\n')}${line}\n`;
}

/**
 * Whether a site that turns frequent visitors away (eCourts) is left alone today: fewer than `every` days since the last
 * visit it answered or refused. `visit`: { day: 'yyyy-mm-dd', … }, or undefined. Gives the next day to ask, or null.
 */
export function restsUntil(visit, every, today) {
  if (!visit) return null;
  const days = Math.max(every, visit.rest ?? 0); // a refused visit may rest longer than the usual gap
  const next = new Date(Date.parse(`${visit.day}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);
  return next > today ? next : null;
}

/**
 * The records in `env` (.env keys), in .env order: { key, kind, title, number, url, enabled, captcha, fields }, and the
 * problems (unknown setting, missing required field). `key` ('ipgrs', 'ipgrs2', …) names the saved last result.
 */
export function records(env) {
  const byPrefix = new Map(),
    problems = [];
  for (const [k, v] of Object.entries(env)) {
    const m = k.match(RECORD_KEY);
    if (!m) continue;
    const [, prefix, n, field] = m;
    const kind = Object.keys(KINDS).find((x) => KINDS[x].prefix === prefix);
    const takes = [...KINDS[kind].need, ...(KINDS[kind].also ?? []), ...COMMON];
    if (!takes.includes(field)) {
      problems.push(`${k}: unknown setting (${prefix} takes ${takes.join(', ')})`);
      continue;
    }
    if (!byPrefix.has(prefix + n)) byPrefix.set(prefix + n, { key: kind + n, kind, fields: {} });
    byPrefix.get(prefix + n).fields[field] = String(v ?? '').trim();
  }
  const list = [...byPrefix.entries()].map(([p, { key, kind, fields: f }]) => {
    const enabled = !/^(false|no|off|0)$/i.test(f.ENABLED ?? '');
    const missing = KINDS[kind].need.filter((x) => !f[x]);
    if (enabled && missing.length) problems.push(`${p}: missing ${missing.map((x) => `${p}_${x}`).join(', ')}`);
    return {
      key,
      kind,
      title: f.TITLE || KINDS[kind].title + (key === kind ? '' : ` ${key.slice(kind.length)}`),
      number: f[KINDS[kind].number] ?? '',
      url: f.URL || KINDS[kind].url(f),
      enabled,
      captcha: KINDS[kind].captcha,
      fields: f,
    };
  });
  return { list, problems };
}

/**
 * The captcha's `len` letters/digits as the model reads them, or null. Plain text, not a JSON schema: measured on
 * Qwen3.8 (2026-10-05) a schema cost accuracy (10/19 accepted vs 13/20). `ask`: kit llm.ask.
 */
export async function readCaptcha(img, len, ask) {
  const prompt = `Read the ${len} characters in this captcha image, left to right. It is case-sensitive: keep each letter's upper or lower case exactly as drawn. Letters may overlap, be distorted, or be partly cut off at the edges; work out each one from the visible strokes. Ignore the dots and noise. Reply with only those ${len} characters, no spaces.`;
  const code = (await ask({ user: prompt, images: [img], maxTokens: 20 })).replace(/[^A-Za-z0-9]/g, '');
  return code.length === len ? code : null;
}

// A history line in brief: short date, no comments. '30/09/2026 12:32:41: X by Y — “…”' -> '30 Sep: X by Y'
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function brief(h) {
  const m = h.match(/^(.*?\d{1,2}:\d{2}(?::\d{2})?(?: [AP]M)?): (.*)$/);
  if (!m) return clip(h, 90);
  const d = m[1].match(/^(\d{1,2})[-/](\d{1,2})[-/]\d{4}/),
    w = m[1].match(/^(\d{1,2} \w{3})/);
  const day = d ? `${+d[1]} ${MON[d[2] - 1]}` : w ? w[1] : m[1];
  const what = m[2].replace(/ — “.*$/, '').replace(/^Grievance has been /i, '');
  return clip(`${day}: ${what.charAt(0).toUpperCase()}${what.slice(1)}`, 90);
}

/** A record's name in the message: title and application/grievance number. */
const name = (site) => `*${site.title}*${site.number ? ` · ${site.number}` : ''}`;
/** Position in the message as a keycap emoji: 1️⃣ … 9️⃣, 🔟, then '11.'. `i`: 0-based. */
export const numeral = (i) => (i < 9 ? `${i + 1}\uFE0F\u20E3` : i === 9 ? '\u{1F51F}' : `${i + 1}.`);

/** A line without the '-' AP PGRS gives for "to nobody": results saved before it was dropped still compare equal. */
const plain = (s) => String(s ?? '').replace(/ → -(?= — |$)| — with -$/, '');
/** The history lines of `r` that the last sent result `prev` did not have. */
const added = (prev, r) => {
  const seen = new Set(prev?.history.map(plain));
  return prev ? r.history.filter((h) => !seen.has(plain(h))) : [];
};
/** Whether `r` differs from the last sent result; a record never sent before counts as changed. */
export const changed = (prev, r) => !prev || plain(prev.status) !== plain(r.status) || added(prev, r).length > 0;

/**
 * One record's lines: ✅ unchanged, 🔔 changed, ⚠️ couldn't check, each after its number (1️⃣ ✅ …, so the lines can be
 * referred to by number); each ends with its link (`site.link`, the short one, else `site.url`). `prev`: last sent
 * result. `r.recap`, if the site gives one, replaces the newest history line in brief (the court case: the last
 * hearing and what was done); `r.note` is a line of its own. A failed check shows the last sent result and, if known,
 * its day (`prev.at`). `i`: the record's 0-based position.
 */
export function section(site, prev, r, i = 0) {
  const link = site.link || site.url ? [`   🔗 ${site.link || site.url}`] : [];
  const byHand = ['rti', 'date'].includes(site.kind); // an error is a wrong .env value, not a failed check
  const n = numeral(i);
  if (r.error)
    return [
      `${n} ⚠️ ${name(site)} — ${byHand ? r.error : "couldn't check today"}`,
      ...(prev ? [`   ↳ Last known${prev.at ? ` (${shortDay(prev.at)})` : ''}: ${prev.short ?? prev.status}`] : []),
      ...(r.note ? [`   ${r.note}`] : []),
      ...link,
    ].join('\n');
  const short = r.short ?? r.status;
  const fresh = added(prev, r);
  if (!prev || !changed(prev, r))
    return [
      `${n} ✅ ${name(site)} — ${short}`,
      ...(r.recap ? [`   ↳ ${r.recap}`] : r.history.length ? [`   ↳ ${brief(r.history.at(-1))}`] : []),
      ...(r.note ? [`   ${r.note}`] : []),
      ...link,
    ].join('\n');
  const was = prev.short ?? prev.status;
  const out = [`${n} 🔔 ${name(site)} — ${was !== short ? `${was} → ${short}` : short}`];
  if (r.recap) out.push(`   ↳ ${r.recap}`);
  else if (fresh.length)
    out.push(`   ↳ ${brief(fresh.at(-1))}${fresh.length > 1 ? ` (+${fresh.length - 1} more)` : ''}`);
  if (r.note) out.push(`   ${r.note}`);
  out.push(...link);
  return out.join('\n');
}

/** One record's full latest update, as the site shows it (quoted), for the details at the bottom; null if none. */
export function detail(site, r, i = 0) {
  if (r.error || site.kind === 'date' || !(r.status || r.latest?.length)) return null;
  return [
    `${numeral(i)} ${name(site)}`,
    `Status: ${r.status}`,
    ...(r.latest ?? []).map((l) => `> ${clip(l, 2000)}`),
  ].join('\n');
}

/** The WhatsApp messages, in sending order: RTI requests go in one of their own. Empty ones are left out. */
export const messages = (sites) =>
  [
    { id: 'status', title: 'Application status', sites: sites.filter((s) => s.kind !== 'rti') },
    { id: 'rti', title: 'RTI status', sites: sites.filter((s) => s.kind === 'rti') },
  ].filter((m) => m.sites.length);

/**
 * The deadline warnings due for one record: each of its `deadlines` ({ what, date }) is warned of once per step of `steps`
 * (days before, e.g. [7, 3, 1]). A step missed (Mac off) is caught up by the next message. A failed check uses the last
 * sent result. `warned(what)`: the { date, step } last sent, or undefined. Gives { what, date, step, text }.
 */
export function alertsFor(site, r, prev, today, steps, warned) {
  const from = r.error ? prev : r;
  // results saved before deadlines existed: the date is in their status
  const old = from?.status?.match(/(Next date|objections till) \w{3} (\d{1,2} \w{3} \d{4})/);
  const list =
    from?.deadlines ??
    (old
      ? [
          {
            what: old[1] === 'Next date' ? 'court hearing' : 'last day for objections',
            date: new Date(`${old[2]} UTC`).toISOString().slice(0, 10),
          },
        ]
      : []);
  return list.flatMap(({ what, date }) => {
    const left = Math.round((Date.parse(date) - Date.parse(today)) / 864e5);
    const step = Math.min(...steps.filter((n) => n >= left));
    if (left < 0 || step === Infinity) return [];
    const sent = warned(what);
    if (sent?.date === date && sent.step <= step) return [];
    const when = left === 0 ? 'TODAY' : left === 1 ? 'TOMORROW' : `in ${left} days`;
    const stale = r.error ? ' · last known date, not confirmed today' : '';
    return [{ what, date, step, text: `⏰ *${site.title}*: ${what} ${when} · ${dayText(new Date(date))}${stale}` }];
  });
}

/**
 * One WhatsApp message: the summary of every record, then the latest update in full of those that changed (or are
 * new). `model`: who read the captchas, if any. `alerts`: deadline warnings, at the top.
 */
export function digest(title, sites, prev, results, model, timeZone, now = new Date(), alerts = []) {
  const day = now.toLocaleDateString('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short' });
  const details = sites
    .map((s, i) =>
      results[s.key].error || !changed(prev[s.key], results[s.key]) ? null : detail(s, results[s.key], i),
    )
    .filter(Boolean);
  return [
    `*${title} · ${day}*`,
    '',
    ...(alerts.length ? [alerts.map((a) => a.text).join('\n'), ''] : []),
    sites.map((s, i) => section(s, prev[s.key], results[s.key], i)).join('\n\n'),
    ...(details.length ? ['', '📋 *Details* · what changed, as written on the site', '', details.join('\n\n')] : []),
    ...(model ? ['', `_🤖 ${model} (local)_`] : []),
  ].join('\n');
}
