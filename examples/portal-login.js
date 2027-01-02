// Your login script for the RTI portal. It reuses lib/captcha.js (captcha) and lib/imessage-otp.js (one-time code).
//
// The login id is PORTAL_LOGIN_ID in the bot's .env. Keep the password in the macOS Keychain, not in any file, once:
//   security add-generic-password -s rti-portal -a "<PORTAL_LOGIN_ID>" -w
//
//   node examples/portal-login.js --check   opens the login page, finds the fields, reads the captcha. No password.
//   node examples/portal-login.js           full login: types the password, the captcha and the one-time code.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import puppeteer from 'puppeteer-core';
import { llm, ROOT } from '../kit.js';
import { readCaptcha } from '../lib/captcha.js';
import { waitForCode } from '../lib/imessage-otp.js';

// The login id comes from the bot's .env: PORTAL_LOGIN_ID. The RTI request numbers are RTI_ID, RTI2_ID, … in the same file.
const ENV_FILE = path.join(ROOT, '.env');
const env = parseEnv(fs.readFileSync(ENV_FILE, 'utf8'));
const ACCOUNT = env.PORTAL_LOGIN_ID;
if (!ACCOUNT) throw new Error(`PORTAL_LOGIN_ID is empty in ${ENV_FILE}`);

const LOGIN_URL = 'https://rtionline.ap.gov.in/templates/citizen/login.php?request_menu=submit_request';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// From the login page ("Citizen Login"): the fields by their placeholders, the captcha image by its label.
const SEL = {
  id: 'input[placeholder="Enter your mobile number or email"]',
  password: 'input[placeholder="Enter Password"]',
  captchaImage: 'img[alt="CAPTCHA"]',
  captchaBox: 'input[placeholder="Enter captcha"]',
  submit: 'button[type="submit"]::-p-text(Login)',
  otp: 'input[autocomplete="one-time-code"], input[name*="otp" i], input[placeholder*="OTP" i]',
};
// The portal's captcha is 6 characters (seen in data/portal-captcha-try-1.png). PORTAL_CAPTCHA_LENGTH in .env overrides it.
const CAPTCHA_LENGTH = Number(env.PORTAL_CAPTCHA_LENGTH || 6);

/** The model's reply, logged: it's the captcha text only, and the captcha is what the site shows anyway. */
async function askLogged(opts) {
  const reply = await llm.ask(opts);
  console.log(`  model reply: "${String(reply).slice(0, 20)}" (${String(reply).length} characters)`);
  return reply;
}

/** The password from the macOS Keychain (stored once with the `security` command above). */
export function keychainPassword(account) {
  return execFileSync('security', ['find-generic-password', '-s', 'rti-portal', '-a', account, '-w'], {
    encoding: 'utf8',
  }).trim();
}

async function openLogin() {
  const browser = await puppeteer.launch({
    headless: false,
    executablePath: CHROME,
    userDataDir: path.join(ROOT, 'data', 'rti-browser-login'),
    defaultViewport: null,
    args: ['--no-first-run'],
  });
  const page = (await browser.pages())[0] ?? (await browser.newPage());
  await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  return { browser, page };
}

/** Opens the login page, checks every field is there, and reads the captcha. Types nothing. */
export async function check() {
  const { browser, page } = await openLogin();
  try {
    const found = {};
    for (const [name, sel] of Object.entries(SEL)) {
      found[name] = Boolean(await page.$(sel).catch(() => null));
    }
    console.log('fields found:', JSON.stringify(found));
    const img = await page.$(SEL.captchaImage);
    if (img) {
      await page.waitForFunction((el) => el.complete && el.naturalWidth > 0, { timeout: 30000 }, img);
      const text = await readCaptcha(await img.screenshot(), CAPTCHA_LENGTH, llm.ask);
      console.log(`captcha read (${CAPTCHA_LENGTH} characters): ${text ? 'yes' : 'no, not that length'}`);
    }
  } finally {
    await browser.close().catch(() => {});
  }
}

/**
 * Signs in: id and password from the Keychain, captcha read by the model, then the one-time code from iMessage.
 * Returns true when the code was entered. Nothing here prints the password or the code.
 */
export async function login({ tries = 3 } = {}) {
  const password = keychainPassword(ACCOUNT);
  const { page } = await openLogin(); // its window stays open, so you can see the result
  try {
    await page.type(SEL.id, ACCOUNT);
    await page.type(SEL.password, password);
    for (let i = 0; i < tries; i++) {
      const img = await page.waitForSelector(SEL.captchaImage, { timeout: 30000 });
      await page.waitForFunction((el) => el.complete && el.naturalWidth > 0, { timeout: 30000 }, img);
      const shot = await img.screenshot();
      fs.writeFileSync(path.join(ROOT, 'data', `portal-captcha-try-${i + 1}.png`), shot); // to see what was read
      const text = await readCaptcha(shot, CAPTCHA_LENGTH, askLogged);
      console.log(`  try ${i + 1}: captcha ${text ? 'read' : 'not read as exactly ' + CAPTCHA_LENGTH + ' characters'}`);
      if (!text) {
        await page.reload({ waitUntil: 'domcontentloaded' }); // a new captcha and empty fields next try
        await page.type(SEL.id, ACCOUNT);
        await page.type(SEL.password, password);
        continue;
      }
      await page.type(SEL.captchaBox, text);
      const since = Date.now();
      await page.click(SEL.submit);
      const otp = await page.waitForSelector(SEL.otp, { timeout: 30000 }).catch(() => null);
      if (!otp) {
        console.log(`  no code screen after try ${i + 1} (captcha or password rejected?)`);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.type(SEL.id, ACCOUNT);
        await page.type(SEL.password, password);
        continue;
      }
      console.log('  code screen: reading the one-time code from iMessage…');
      const code = await waitForCode({ sinceMs: since, timeoutMs: 180000 });
      if (!code) {
        console.log('  no code in iMessage within 3 minutes: type it in the window.');
        return false;
      }
      await otp.type(code.code);
      await page.keyboard.press('Enter');
      console.log('  code entered (submitted).');
      return true;
    }
    console.log('  not signed in after all tries.');
    return false;
  } finally {
    // the window stays open so you can see the result; close it yourself
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await llm.acquire(); // the local model reads the captcha
  try {
    if (process.argv.includes('--check')) await check();
    else await login();
  } finally {
    llm.release();
  }
}
