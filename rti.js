// npm run rti: goes through the RTI requests in .env with you. For each it copies the number, opens its portal in a
// Chrome window of its own (you sign in: password and captcha are yours), asks what stage it shows, and writes that
// into .env for the next message. When the portal asks for a one-time code, the code is read from iMessage and entered.
//   npm run rti -- --only=rti3
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { parseEnv } from 'node:util';
import puppeteer from 'puppeteer-core';
import { DATA, KIT_DEFAULTS, ROOT } from './kit.js';
import { waitForCode } from './lib/imessage-otp.js';
import { records, rtiStatus, setEnv } from './rules.js';

const file = path.join(ROOT, '.env');
const settings = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const today = new Date().toLocaleDateString('en-CA', { timeZone: settings.timezone ?? KIT_DEFAULTS.timezone });
const ddmm = today.split('-').reverse().join('/');
const only = process.argv
  .find((a) => a.startsWith('--only='))
  ?.slice(7)
  .split(',');
const text = fs.readFileSync(file, 'utf8');
const values = parseEnv(text); // in no particular order, so the keys are taken in the file's
const keys = [...text.matchAll(/^\s*([A-Z][A-Z0-9_]*)\s*=/gm)].map((m) => m[1]);
const list = records(Object.fromEntries(keys.map((k) => [k, values[k]]))).list.filter(
  (r) => r.kind === 'rti' && (only ? only.includes(r.key) : r.enabled),
);
if (!list.length) {
  console.error('No RTI records to go through in .env.');
  process.exit(1);
}
const save = (pairs) => {
  // read again each time, so edits made meanwhile are kept; replaced in one step
  let text = fs.readFileSync(file, 'utf8');
  for (const [key, value, after] of pairs) text = setEnv(text, key, value, after);
  fs.writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
};

// A Chrome of its own, with its own profile (data/rti-browser, kept between runs, so a sign-in lasts), not your
// everyday Chrome.
const browser = await puppeteer.launch({
  headless: false,
  executablePath: settings.chromePath,
  userDataDir: path.join(DATA, 'rti-browser'),
  defaultViewport: null,
  args: ['--no-first-run'],
});

/** Fields on the page a one-time code goes into (not the captcha, not the password or the mobile number). */
const OTP_FIELD = () => {
  const skip = /captcha|password|mobile|email|user/i;
  const field = [...document.querySelectorAll('input')].find(
    (i) =>
      i.offsetParent !== null &&
      /otp|one-time|verification|\bcode\b/i.test(
        `${i.autocomplete} ${i.name} ${i.id} ${i.placeholder} ${i.getAttribute('aria-label') ?? ''}`,
      ) &&
      !skip.test(`${i.name} ${i.id} ${i.placeholder}`),
  );
  if (field) field.setAttribute('data-rti-otp', '1');
  return Boolean(field);
};

/**
 * Watches a portal page: when its one-time-code field shows, reads the newest code that came from iMessage since the
 * watch began, types it in and presses Enter. Stops when done or when the window is closed. Never logs the code.
 */
async function watchForCode(page, since) {
  let lastShape = '';
  while (!page.isClosed()) {
    // Record the page's fields (names, types, labels; never the values) each time the page changes, so the
    // code step can be matched to what the portal shows. Written to data/rti-portal-pages.txt.
    const shape = await page
      .evaluate(() => ({
        url: location.pathname,
        fields: [...document.querySelectorAll('input, button, select')].map((i) =>
          [
            i.tagName,
            i.type,
            i.name,
            i.id,
            i.autocomplete,
            i.placeholder,
            i.maxLength > 0 ? i.maxLength : '',
            i.textContent?.trim().slice(0, 30),
            i.offsetParent !== null ? 'visible' : 'hidden',
          ].join(' | '),
        ),
      }))
      .catch(() => null);
    const key = JSON.stringify(shape);
    if (shape && key !== lastShape) {
      lastShape = key;
      fs.appendFileSync(
        path.join(DATA, 'rti-portal-pages.txt'),
        `${new Date().toISOString()} ${shape.url}\n${shape.fields.join('\n')}\n\n`,
      );
    }
    const shown = await page.evaluate(OTP_FIELD).catch(() => false);
    if (shown) {
      console.log('  one-time code asked: reading it from iMessage…');
      try {
        const found = await waitForCode({ sinceMs: since, timeoutMs: 180000 });
        if (!found) {
          console.log('  no code in iMessage within 3 minutes: type it in the window yourself.');
          return;
        }
        const field = await page.$('[data-rti-otp="1"]');
        await field.click();
        await field.type(found.code, { delay: 60 });
        await page.keyboard.press('Enter');
        console.log('  code entered from iMessage (submitted). Check the window.');
      } catch (err) {
        console.log(`  ${err.message}`);
        return;
      }
      return;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.on('close', async () => {
  // Ctrl-C or Ctrl-D: what was answered is already saved
  await browser.close().catch(() => {});
  process.exit(0);
});
const pages = new Map(); // url → page (one window tab per portal)
console.log('Enter = the stage is still the same · s = skip · anything else = the new stage');
console.log(
  '(start it with Replied, First appeal filed, First appeal decided, Second appeal or Closed when that fits)',
);
for (const [i, r] of list.entries()) {
  const p = r.key.toUpperCase();
  console.log(`\n${i + 1}/${list.length} ${r.title}\n  ${r.number} (copied)\n  now: ${r.fields.STAGE}`);
  execFileSync('pbcopy', { input: r.number });
  if (!pages.has(r.url)) {
    const page = (await browser.pages())[0] ?? (await browser.newPage()); // the window's first tab, as it starts
    const since = Date.now();
    await page.goto(r.url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((err) => {
      console.log(`  could not open the portal (${err.message.split('\n')[0]}): open it yourself`);
    });
    pages.set(r.url, page);
    watchForCode(page, since); // runs alongside the questions below
  }
  const stage = (await rl.question('  stage on the portal: ')).trim();
  if (/^s$/i.test(stage)) continue;
  if (!stage) {
    save([[`${p}_CHECKED`, ddmm, `${p}_STAGE`]]);
    continue;
  }
  for (;;) {
    const date = (await rl.question(`  since which date? (dd/mm/yyyy, Enter = ${ddmm}): `)).trim() || ddmm;
    try {
      const s = rtiStatus({ ...r.fields, STAGE: `${date} ${stage}`, CHECKED: ddmm }, today);
      save([
        [`${p}_STAGE`, `${date} ${stage}`],
        [`${p}_CHECKED`, ddmm, `${p}_STAGE`],
      ]);
      console.log(`  saved: ${s.short}${s.recap ? `\n  ${s.recap}` : ''}`);
      break;
    } catch (err) {
      console.log(`  ${err.message}`);
    }
  }
}
console.log('\nDone. The next WhatsApp message shows these.');
rl.close();
