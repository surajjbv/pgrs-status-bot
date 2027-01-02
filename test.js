// Digest rules (the sites and the model are not called).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  alertsFor,
  numeral,
  brief,
  changed,
  dateStatus,
  dayText,
  ddmmyyyy,
  detail,
  digest,
  messages,
  nice,
  readCaptcha,
  records,
  restsUntil,
  rtiStatus,
  section,
  setEnv,
  who,
  workingDaysAfter,
} from './rules.js';
import { appleMs, codeIn, latestCode, messageText } from './lib/imessage-otp.js';

const site = {
  key: 'emunicipal',
  title: 'Property Tax',
  number: 'A-1',
  url: 'https://example.gov.in/status',
  link: 'https://tinyurl.com/abc',
};
const r1 = {
  short: 'Assistant approved',
  status: 'Assistant Approved',
  history: ['28/09/2026 10:00:00: Created by A — “ok”', '29/09/2026 11:00:00: Assistant Approved by B'],
  latest: ['29/09/2026 11:00:00', 'Assistant Approved', 'By: B'],
};
const r2 = {
  short: 'Bill collector approved',
  status: 'Bill Collector Approved',
  history: [...r1.history, '30/09/2026 12:32:41: Bill Collector Approved by C D NAME — “checked”'],
};

test('nice, who, brief', () => {
  assert.equal(nice('InProcess'), 'In process');
  assert.equal(nice('IN PROGRESS'), 'In progress');
  assert.equal(who('1234567::A B NAME'), 'A B NAME');
  assert.equal(
    brief('30/09/2026 12:32:41: Bill Collector Approved by C D NAME — “checked”'),
    '30 Sep: Bill Collector Approved by C D NAME',
  );
  assert.equal(brief('28 Sep 2026 10:15 AM: Grievance has been assigned to X'), '28 Sep: Assigned to X');
  assert.equal(brief('no date here'), 'no date here');
});

test('section: number and link always; first sight, unchanged, changed, failed', () => {
  const same =
    '1️⃣ ✅ *Property Tax* · A-1 — Assistant approved\n   ↳ 29 Sep: Assistant Approved by B\n   🔗 https://tinyurl.com/abc';
  assert.equal(section(site, undefined, r1), same);
  assert.equal(section(site, r1, r1), same);
  assert.equal(
    section(site, r1, r2),
    '1️⃣ 🔔 *Property Tax* · A-1 — Assistant approved → Bill collector approved\n   ↳ 30 Sep: Bill Collector Approved by C D NAME\n   🔗 https://tinyurl.com/abc',
  );
  assert.equal(
    section(site, r1, { error: 'HTTP 500' }),
    "1️⃣ ⚠️ *Property Tax* · A-1 — couldn't check today\n   ↳ Last known: Assistant approved\n   🔗 https://tinyurl.com/abc",
  );
  assert.equal(
    section({ ...site, number: '', link: null }, { ...r1, at: '2026-12-26' }, { error: 'x' }),
    "1️⃣ ⚠️ *Property Tax* — couldn't check today\n   ↳ Last known (26 Dec): Assistant approved\n   🔗 https://example.gov.in/status",
  );
  assert.equal(section(site, undefined, { error: 'x' }).split('\n').length, 2);
});

test('detail: status and the latest update in full, quoted; nothing for a failed check', () => {
  const long = 'x '.repeat(400).trim();
  assert.equal(
    detail(site, { ...r1, latest: [...r1.latest, `Comments: ${long}`] }),
    `1️⃣ *Property Tax* · A-1\nStatus: Assistant Approved\n> 29/09/2026 11:00:00\n> Assistant Approved\n> By: B\n> Comments: ${long}`,
  );
  assert.equal(detail(site, { status: 'Open', history: [] }), '1️⃣ *Property Tax* · A-1\nStatus: Open');
  assert.equal(detail(site, { error: 'HTTP 500' }), null);
});

test('digest: header, sections, details, model footer only when the model read captchas', () => {
  const now = new Date('2026-10-05T05:00:00Z');
  assert.equal(
    digest('Application status', [site], {}, { emunicipal: r1 }, 'Qwen 3.8 27B', 'Asia/Kolkata', now),
    [
      '*Application status · Mon 5 Oct*',
      '',
      '1️⃣ ✅ *Property Tax* · A-1 — Assistant approved',
      '   ↳ 29 Sep: Assistant Approved by B',
      '   🔗 https://tinyurl.com/abc',
      '',
      '📋 *Details* · what changed, as written on the site',
      '',
      '1️⃣ *Property Tax* · A-1',
      'Status: Assistant Approved',
      '> 29/09/2026 11:00:00',
      '> Assistant Approved',
      '> By: B',
      '',
      '_🤖 Qwen 3.8 27B (local)_',
    ].join('\n'),
  );
  assert.ok(!digest('T', [site], {}, { emunicipal: r1 }, null, 'Asia/Kolkata', now).includes('🤖'));
  assert.ok(!digest('T', [site], {}, { emunicipal: { error: 'x' } }, null, 'Asia/Kolkata', now).includes('Details'));
});

test('digest: full details only for records that changed; RTI requests in a message of their own', () => {
  const other = { ...site, key: 'pgrs', kind: 'pgrs', title: 'AP Grievance', number: 'P-1' };
  const rti = { ...site, key: 'rti', kind: 'rti', title: 'AP RTI', number: 'R-1' };
  const say = (prev, res) => digest('T', [site, other], prev, res, null, 'Asia/Kolkata');
  assert.ok(!say({ emunicipal: r1, pgrs: r1 }, { emunicipal: r1, pgrs: r1 }).includes('Details'));
  const details = say({ emunicipal: r1, pgrs: r1 }, { emunicipal: r1, pgrs: r2 }).split('📋')[1];
  assert.ok(details.includes('2️⃣ *AP Grievance*') && !details.includes('Property Tax'));
  assert.ok(!say({ emunicipal: r1, pgrs: r1 }, { emunicipal: r1, pgrs: { error: 'x' } }).includes('Details'));
  assert.deepEqual(
    messages([rti, site, other]).map((m) => [m.id, m.title, m.sites.map((s) => s.key)]),
    [
      ['status', 'Application status', ['emunicipal', 'pgrs']],
      ['rti', 'RTI status', ['rti']],
    ],
  );
  assert.deepEqual(
    messages([rti]).map((m) => m.id),
    ['rti'],
  );
});

test('records: groups of .env keys, defaults, numbered extras, ENABLED toggle, problems', () => {
  const { list, problems } = records({
    GROUP_NAME: 'g',
    PGRS_ID: 'P1',
    IPGRS_ID: '1',
    IPGRS_MOBILE: '9',
    IPGRS2_ID: '2',
    IPGRS2_MOBILE: '8',
    IPGRS2_TITLE: 'Old one',
    IPGRS2_ENABLED: 'false',
    EMUN_ULB_ID: '1000',
    EMUN_APP: 'A-1',
    EMUN_URL: 'https://example.gov.in/x',
    EMUN_ENABLED: 'yes',
  });
  assert.deepEqual(problems, []);
  assert.deepEqual(
    list.map((r) => [r.key, r.title, r.number, r.enabled, r.url]),
    [
      ['pgrs', 'AP Grievance', 'P1', true, 'https://pgrs.ap.gov.in/ApplicationStatus.aspx'],
      ['ipgrs', 'KA Grievance', '1', true, 'https://ipgrs.karnataka.gov.in/Grievance/GetGrievanceStatus?grievanceId=1'],
      ['ipgrs2', 'Old one', '2', false, 'https://ipgrs.karnataka.gov.in/Grievance/GetGrievanceStatus?grievanceId=2'],
      ['emunicipal', 'Property Tax', 'A-1', true, 'https://example.gov.in/x'],
    ],
  );
  assert.deepEqual(list[1].fields, { ID: '1', MOBILE: '9' });
  assert.equal(records({ PGRS3_ID: 'x' }).list[0].title, 'AP Grievance 3');
  assert.deepEqual(records({ IPGRS_ID: '1', IPGRS_MOBIEL: '9', PGRS2_ENABLED: 'off' }).problems, [
    'IPGRS_MOBIEL: unknown setting (IPGRS takes ID, MOBILE, TITLE, URL, ENABLED)',
    'IPGRS: missing IPGRS_MOBILE',
  ]);
});

test('captcha: exactly len letters/digits from the model reply, else null', async () => {
  const ask = (reply) => async () => reply;
  assert.equal(await readCaptcha(Buffer.from([0x89]), 5, ask(' QGMPs\n')), 'QGMPs');
  assert.equal(await readCaptcha(Buffer.from([0x89]), 5, ask('Q G-M P s')), 'QGMPs');
  assert.equal(await readCaptcha(Buffer.from([0x89]), 6, ask('QGMPs')), null);
});

test('court case: CNR record, next date and last hearing recap in the summary', async () => {
  const { courtDay } = await import('./sources.js');
  assert.equal(courtDay('16-12-2026'), 'Wed 16 Dec 2026');
  assert.equal(courtDay('soon'), '');
  const [c] = records({ ECOURTS_CNR: 'XXAB010000012024' }).list;
  assert.deepEqual([c.key, c.title, c.number, c.captcha], ['ecourts', 'Court Case', 'XXAB010000012024', true]);
  const court = { ...site, key: 'ecourts', title: 'Court Case', number: 'XXAB01' };
  const was = {
    short: '📅 Next: Thu 1 Oct 2026 · Examination',
    status: 'Next date Thu 1 Oct 2026',
    history: ['17-08-2026: EXAMINATION (next 01-10-2026)'],
    recap: 'Last date Mon 17 Aug: Examination',
  };
  const now = {
    short: '📅 Next: Wed 16 Dec 2026 · Examination',
    status: 'Next date Wed 16 Dec 2026',
    history: [...was.history, '01-10-2026: EXAMINATION (next 16-12-2026)'],
    recap: 'Last date Thu 1 Oct: Witness absent',
  };
  assert.equal(
    section(court, was, now),
    '1️⃣ 🔔 *Court Case* · XXAB01 — 📅 Next: Thu 1 Oct 2026 · Examination → 📅 Next: Wed 16 Dec 2026 · Examination\n   ↳ Last date Thu 1 Oct: Witness absent\n   🔗 https://tinyurl.com/abc',
  );
  assert.equal(
    section(court, now, now),
    '1️⃣ ✅ *Court Case* · XXAB01 — 📅 Next: Wed 16 Dec 2026 · Examination\n   ↳ Last date Thu 1 Oct: Witness absent\n   🔗 https://tinyurl.com/abc',
  );
});

test('e-Khata: notice date, objection end (15 working days, skipping Sundays and 2nd/4th Saturdays)', () => {
  const notice = ddmmyyyy('24/11/2026 16:22:39');
  assert.equal(notice.toISOString().slice(0, 10), '2026-11-24');
  // Tue 24 Nov: 28 Nov is the 4th Saturday, 12 Dec the 2nd: both skipped, so 15 working days end on Mon 14 Dec
  assert.equal(dayText(workingDaysAfter(notice, 15)), 'Mon 14 Dec 2026');
  // a holiday on 14 Dec pushes the end to the next working day
  assert.equal(dayText(workingDaysAfter(notice, 15, new Set(['2026-12-14']))), 'Tue 15 Dec 2026');
  assert.equal(ddmmyyyy('not a date'), null);
});

test('numbering: keycap emoji 1-9, then 🔟, then plain numbers; the record keeps its number in every section', () => {
  assert.equal(numeral(0), '1\uFE0F\u20E3');
  assert.equal(numeral(8), '9\uFE0F\u20E3');
  assert.equal(numeral(9), '\u{1F51F}');
  assert.equal(numeral(10), '11.');
  assert.equal(section(site, r1, r1, 2).split('\n')[0], `3\uFE0F\u20E3 ✅ *Property Tax* · A-1 — Assistant approved`);
  assert.equal(detail(site, r1, 1).split('\n')[0], `2\uFE0F\u20E3 *Property Tax* · A-1`);
});

test('RTI: reply due after 30 days, then the first appeal; 🔔 only when the stage or period changes', () => {
  const rec = { ID: 'X/R/2026/1', FILED: '30/12/2026', STAGE: '30/12/2026 With the Nodal officer' };
  const [c] = records({ RTI_ID: rec.ID, RTI_FILED: rec.FILED, RTI_STAGE: rec.STAGE }).list;
  assert.deepEqual([c.key, c.title, c.number, c.captcha], ['rti', 'AP RTI', 'X/R/2026/1', false]);
  const day0 = rtiStatus(rec, '2026-12-30'),
    day1 = rtiStatus(rec, '2026-12-31');
  assert.equal(day0.short, 'With the Nodal officer · reply due Fri 29 Jan 2027');
  assert.equal(day0.recap, 'Reply: 30 days left');
  assert.equal(day1.recap, 'Reply: 29 days left');
  assert.match(section(c, day0, day1), /✅/);
  assert.equal(rtiStatus(rec, '2027-01-29').recap, 'Reply: today is the last day');
  const late = rtiStatus(rec, '2027-01-30');
  assert.equal(late.short, 'Reply overdue · first appeal by Sun 28 Feb 2027');
  assert.match(section(c, day1, late), /🔔/);
  assert.equal(rtiStatus(rec, '2027-03-01').short, 'Reply overdue · first appeal period over');
  const done = rtiStatus({ ...rec, STAGE: '20/01/2027 Replied: SOP copy received' }, '2027-02-15');
  assert.deepEqual(
    [done.short, done.recap],
    ['Replied: SOP copy received', 'First appeal, if the reply falls short: 4 days left, by Fri 19 Feb 2027'],
  );
  assert.match(section(c, day1, done), /🔔/);
  assert.throws(() => rtiStatus({ ...rec, FILED: 'soon' }, '2027-01-01'), /dd\/mm\/yyyy/);
});

test('RTI: appeal stages, hand-noted stage, bad dates', () => {
  const at = (STAGE, today, FILED = '30/12/2026') => rtiStatus({ FILED, STAGE }, today);
  const appeal = '05/02/2027 First appeal filed';
  assert.equal(at(appeal, '2027-02-10').short, 'First appeal filed · order due Mon 22 Mar 2027');
  assert.equal(at(appeal, '2027-03-23').short, 'First appeal order overdue · second appeal by Sun 20 Jun 2027');
  assert.equal(at('01/03/2027 First appeal decided', '2027-03-02').recap, 'Second appeal: 89 days left');
  assert.deepEqual(
    [at('01/03/2027 Second appeal filed', '2027-04-02')].flatMap((r) => [r.recap, r.note]),
    ['', ''],
  );
  assert.match(at('20/01/2027 Replied', '2027-03-01').recap, /period over since Fri 19 Feb 2027/);
  assert.match(at('30/12/2026 With the PIO', '2027-02-02').recap, /stage: With the PIO/);
  assert.equal(at('30-12-2026 With the PIO', '2027-01-02').note, '✍️ Stage noted by hand on 30 Dec');
  assert.match(at('30/12/2026 With the PIO', '2027-01-07').note, /8 days ago \(30 Dec\): look on the portal/);
  for (const bad of ['30/12/2026', 'With the PIO 30/12/2026', '31/02/2027 X', '05/01/2028 X', '29/12/2026 X'])
    assert.throws(() => at(bad, '2027-03-05'), /dd\/mm\/yyyy/, bad);
  const rti = { ...site, key: 'rti', kind: 'rti' };
  assert.match(section(rti, undefined, { error: 'RTI_STAGE has a date before' }), /RTI_STAGE has a date before/);
});

test('AP PGRS: dropping the "-" recipient is not a change against results saved with it', () => {
  const old = { status: 'REDRESSED — with -', history: ['22-12-2026 01:24:37 PM: Redressed → - — “ok”'] };
  const now = { status: 'REDRESSED', history: ['22-12-2026 01:24:37 PM: Redressed — “ok”'] };
  assert.equal(changed(old, now), false);
  assert.equal(changed(old, { ...now, status: 'REOPENED — with X' }), true);
  assert.equal(brief(now.history[0]), '22 Dec: Redressed');
  assert.equal(nice(undefined), '');
  assert.equal(brief('22-12-2026 01:24:37 PM: '), '22 Dec:');
});

test('e-Khata: objections closed after the last day; a notice once seen is kept; late alert', async () => {
  const { ekhataResult } = await import('./sources.js');
  const notice = { date: '18/12/2026 09:01:33', app: '12345', mutation: 'gift' };
  const say = (today, more) =>
    ekhataResult({
      epid: 'Available',
      notice,
      checked: 9,
      rec: { APP: '12345', EPID: '1' },
      today,
      holidays: new Set(['2026-12-25', '2027-01-15', '2027-01-26']),
      ...more,
    });
  const open = say('2027-01-07');
  assert.equal(open.short, 'Available · objections till Thu 7 Jan 2027');
  const closed = say('2027-01-08');
  assert.equal(closed.short, 'Available · objections closed Thu 7 Jan 2027');
  assert.equal(changed(open, closed), true);
  assert.deepEqual(closed.history, open.history);
  assert.deepEqual(say('2027-01-08', { notice: undefined, prev: open }), closed);
  assert.match(say('2027-01-08', { notice: undefined }).short, /notice not out/);
  assert.ok(!say('2027-01-21').short.includes('no decision'));
  assert.match(say('2027-01-22').short, /no decision/);
  assert.throws(() => say('2027-01-08', { notice: { ...notice, date: '' } }), /no date/);
});

test('court case: open, disposed, unreadable', async () => {
  const { courtResult } = await import('./sources.js');
  const rows = [['Judge A', '16-12-2026', '19-02-2027', 'EXAMINATION']];
  const open = courtResult(
    { label: { 'case stage': 'EXAMINATION' }, rows },
    'Business\t:\tJudge on leave.\n\nNext Purpose : X',
  );
  assert.equal(open.short, '📅 Next: Fri 19 Feb 2027 · Examination');
  assert.equal(open.recap, 'Last date Wed 16 Dec: Judge on leave.');
  const label = {
    'case status': 'Case disposed',
    'nature of disposal': 'Withdrawn',
    'decision date': '19th February 2027',
  };
  assert.equal(courtResult({ label, rows }, '').short, '⚖️ Disposed: Withdrawn (19th February 2027)');
  assert.throws(() => courtResult({ label: {}, rows: [] }, ''), /no case status/);
});

test('eCourts rest days: not asked again until `every` days after the last visit', () => {
  assert.equal(restsUntil(undefined, 3, '2027-01-02'), null);
  assert.equal(restsUntil({ day: '2027-01-02' }, 3, '2027-01-04'), '2027-01-05');
  assert.equal(restsUntil({ day: '2027-01-02' }, 3, '2027-01-05'), null);
  assert.equal(restsUntil({ day: '2027-01-02' }, 0, '2027-01-02'), null);
  // a refused visit rests its own, longer number of days
  assert.equal(restsUntil({ day: '2027-01-02', rest: 7 }, 1, '2027-01-08'), '2027-01-09');
  assert.equal(restsUntil({ day: '2027-01-02', rest: 7 }, 1, '2027-01-09'), null);
});

test('npm run rti: writes the stage and the day looked into .env, nothing else', () => {
  const env = '# a\nRTI_ID=1\nRTI_STAGE=30/12/2026 X\nRTI2_STAGE=30/12/2026 Y\n';
  const next = setEnv(env, 'RTI_STAGE', '05/01/2027 Costs $& #2');
  assert.equal(next, '# a\nRTI_ID=1\nRTI_STAGE="05/01/2027 Costs $& #2"\nRTI2_STAGE=30/12/2026 Y\n');
  assert.match(setEnv(env, 'RTI_CHECKED', '06/01/2027', 'RTI_STAGE'), /X\nRTI_CHECKED=06\/01\/2027\nRTI2_STAGE/);
  const rec = { FILED: '30/12/2026', STAGE: '30/12/2026 X', CHECKED: '10/01/2027' };
  assert.equal(rtiStatus(rec, '2027-01-12').note, '✍️ Stage noted by hand on 10 Jan');
  assert.equal(rtiStatus(rec, '2027-01-12').short, rtiStatus({ ...rec, CHECKED: '' }, '2027-01-12').short);
  assert.deepEqual(records({ RTI_ID: '1', RTI_FILED: 'x', RTI_STAGE: 'y', RTI_CHECKED: 'z' }).problems, []);
});

test('deadline alerts: once at 7, 3 and 1 days, missed ones caught up, last known date after a failed check', () => {
  const court = { ...site, key: 'ecourts', kind: 'ecourts', title: 'Court Case' };
  const r = { status: 'x', history: [], deadlines: [{ what: 'court hearing', date: '2027-02-19' }] };
  const run = (days, res = r, prev) => {
    let sent;
    return days
      .filter((d) => {
        const [a] = alertsFor(court, res, prev, d, [7, 3, 1], () => sent);
        if (a) sent = a;
        return a;
      })
      .map((d) => +d.slice(-2));
  };
  const feb = Array.from({ length: 13 }, (_, i) => `2027-02-${String(i + 8).padStart(2, '0')}`);
  assert.deepEqual(run(feb), [12, 16, 18]);
  assert.deepEqual(run(['2027-02-13', '2027-02-14', '2027-02-17', '2027-02-19']), [13, 17, 19]);
  const text = (day, res = r, prev) => alertsFor(court, res, prev, day, [7, 3, 1], () => undefined)[0]?.text;
  assert.equal(text('2027-02-16'), '⏰ *Court Case*: court hearing in 3 days · Fri 19 Feb 2027');
  assert.match(text('2027-02-18'), /TOMORROW/);
  assert.match(text('2027-02-19'), /TODAY/);
  const old = { status: 'Next date Fri 19 Feb 2027 · Stage X', history: [] };
  assert.match(text('2027-02-16', { error: 'x' }, old), /hearing in 3 days .* last known date, not confirmed today/);
  assert.equal(text('2027-02-16', { error: 'x' }), undefined);
  // an adjourned hearing is warned of again
  assert.equal(alertsFor(court, r, r, '2027-02-18', [7, 3, 1], () => ({ date: '2027-02-10', step: 1 })).length, 1);
  const [a] = alertsFor(court, r, r, '2027-02-16', [7, 3, 1], () => undefined);
  const say = digest('T', [court], { ecourts: r }, { ecourts: r }, null, 'Asia/Kolkata', new Date('2027-02-16'), [a]);
  assert.ok(say.startsWith(`*T · Tue 16 Feb*\n\n${a.text}\n\n1`));
});

test('deadlines: RTI appeals by stage, e-Khata objections, court date in both forms', async () => {
  const { courtResult, ekhataResult } = await import('./sources.js');
  const rti = (STAGE, today) => rtiStatus({ FILED: '30/12/2026', STAGE }, today).deadlines.map((d) => [d.what, d.date]);
  assert.deepEqual(rti('30/12/2026 With the PIO', '2027-01-29'), []);
  assert.deepEqual(rti('30/12/2026 With the PIO', '2027-01-30'), [['last day for the first appeal', '2027-02-28']]);
  assert.deepEqual(rti('20/01/2027 Replied', '2027-01-31'), [['last day for the first appeal', '2027-02-19']]);
  assert.deepEqual(rti('05/02/2027 First appeal filed', '2027-02-10'), []);
  assert.deepEqual(rti('05/02/2027 First appeal filed', '2027-03-23'), [
    ['last day for the second appeal', '2027-06-20'],
  ]);
  assert.deepEqual(rti('01/03/2027 Closed', '2027-03-23'), []);
  const notice = { date: '18/12/2026 09:01:33', app: '1', mutation: 'gift' };
  const e = ekhataResult({ epid: 'X', notice, rec: {}, today: '2027-01-03', holidays: new Set(['2026-12-25']) });
  assert.equal(e.deadlines[0].date, '2027-01-07');
  const label = { 'next hearing date': '19th February 2027', 'case stage': 'X' };
  const c = courtResult({ label, rows: [] }, '');
  assert.deepEqual([c.short, c.deadlines[0].date], ['📅 Next: Fri 19 Feb 2027 · X', '2027-02-19']);
  const gone = { ...label, 'nature of disposal': 'Withdrawn' };
  assert.deepEqual(courtResult({ label: gone, rows: [] }, '').deadlines, []);
});

test('a date of your own: shown without a link, warned of, over once passed', () => {
  const env = { DATE_ON: '20/03/2030', DATE_WHAT: 'last day to appeal', DATE_TITLE: 'Council', DATE_REF: 'M/1' };
  const { list, problems } = records(env);
  assert.deepEqual(problems, []);
  const [s] = list;
  const r = dateStatus(s.fields, '2030-03-13');
  assert.equal(
    section(s, undefined, r),
    '1️⃣ ✅ *Council* · M/1 — last day to appeal · Wed 20 Mar 2030\n   ↳ 7 days left',
  );
  assert.equal(detail(s, r), null);
  assert.equal(changed(r, dateStatus(s.fields, '2030-03-14')), false);
  const [a] = alertsFor(s, r, undefined, '2030-03-13', [7, 3, 1], () => undefined);
  assert.equal(a.text, '⏰ *Council*: last day to appeal in 7 days · Wed 20 Mar 2030');
  assert.deepEqual([r.over, dateStatus(s.fields, '2030-03-21').over], [false, true]);
  assert.equal(dateStatus(s.fields, '2030-03-20').over, false);
  assert.throws(() => dateStatus({ ON: '31/02/2030', WHAT: 'x' }, '2030-01-01'), /DATE_ON needs/);
  assert.match(section(s, undefined, { error: 'DATE_ON needs dd/mm/yyyy' }), /DATE_ON needs/);
});

test('otp: a code is a 4-8 digit number the words call one; years and references are not', () => {
  assert.equal(codeIn('Your OTP is 482913. Do not share it.'), '482913');
  assert.equal(codeIn('482913 is your verification code'), '482913');
  assert.equal(codeIn('Use code: 7731 to sign in'), '7731');
  assert.equal(codeIn('RTI ABC01/R/2026/00001 was received on 2026'), null);
  assert.equal(codeIn('Lunch at 12345 tomorrow'), null);
});

test('otp: the newest incoming code after the time, own messages and older ones left out', () => {
  const ns = (ms) => Math.round((ms - Date.UTC(2001, 0, 1)) * 1e6);
  const rows = [
    { text: 'OTP 111111', date: ns(Date.UTC(2027, 0, 2, 10)), is_from_me: 0 },
    { text: 'OTP 222222', date: ns(Date.UTC(2027, 0, 2, 11)), is_from_me: 1 },
    { text: 'Your code is 333333', date: ns(Date.UTC(2027, 0, 2, 12)), is_from_me: 0 },
  ];
  assert.deepEqual(latestCode(rows, Date.UTC(2027, 0, 2, 10, 30)), { code: '333333', at: Date.UTC(2027, 0, 2, 12) });
  assert.equal(latestCode(rows, Date.UTC(2027, 0, 2, 13)), null);
  // old (seconds) Apple dates and the attributedBody text (text NULL) are read too
  const blob = Buffer.from(`\x01NSString\x01+\x1aYour OTP is 908172 for login`, 'latin1').toString('hex');
  assert.equal(messageText({ text: null, ab: blob }), 'NSString Your OTP is 908172 for login');
  assert.equal(codeIn(messageText({ text: null, ab: blob })), '908172');
  assert.equal(appleMs(Math.round((Date.UTC(2027, 0, 2) - Date.UTC(2001, 0, 1)) / 1000)), Date.UTC(2027, 0, 2));
});

test('captcha: any length from 4 to 8 characters, the count left to the model', async () => {
  const { readAnyCaptcha } = await import('./lib/captcha.js');
  const reply = (text) => async () => text;
  assert.equal(await readAnyCaptcha('img', reply('SmkDBC')), 'SmkDBC'); // 6
  assert.equal(await readAnyCaptcha('img', reply('ab-12cd')), 'ab12cd'); // symbols dropped
  assert.equal(await readAnyCaptcha('img', reply('abc')), null); // 3: too short
  assert.equal(await readAnyCaptcha('img', reply('abcdefghi')), null); // 9: too long
});
