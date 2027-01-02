// One-time codes from iMessage: reads the Messages database on this Mac (read-only) and finds the newest code that
// arrived after a given time. Needs Full Disk Access for the app that runs node (System Settings › Privacy & Security).
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

export const MESSAGES_DB = path.join(os.homedir(), 'Library/Messages/chat.db');
const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1);

/** Apple's message date (nanoseconds since 2001, or seconds on old macOS) as epoch milliseconds. */
export const appleMs = (d) => (Math.abs(Number(d)) > 1e11 ? Number(d) / 1e6 : Number(d) * 1000) + APPLE_EPOCH_MS;

/** The text of a message: its `text`, or for newer macOS the printable run of `attributedBody` (hex). */
export function messageText(row) {
  if (row.text) return row.text;
  if (!row.ab) return '';
  const raw = Buffer.from(row.ab, 'hex').toString('latin1');
  return raw.match(/[\x20-\x7e\u00a0-\u00ff]{4,}/g)?.join(' ') ?? '';
}

const KEYWORD = /\b(otp|one[- ]time|verification|verify|code|pin|password)\b/i;

/**
 * The code in a message, or null: a 4–8 digit number that the words around it call a code. Text that only has a
 * number (a year, a reference) is not a code.
 */
export function codeIn(text) {
  if (!KEYWORD.test(text)) return null;
  const near =
    text.match(/\b(?:otp|code|pin|password)\b[^0-9]{0,40}?(\d{4,8})\b/i) ??
    text.match(/\b(\d{4,8})\b[^0-9]{0,40}?\b(?:is your|otp|code)\b/i);
  return near?.[1] ?? null;
}

/** The newest code among `rows` (message rows from readMessages) that arrived after `sinceMs`: { code, at } or null. */
export function latestCode(rows, sinceMs) {
  let best = null;
  for (const row of rows) {
    if (row.is_from_me) continue;
    const at = appleMs(row.date);
    if (at <= sinceMs) continue;
    const code = codeIn(messageText(row));
    if (code && (!best || at > best.at)) best = { code, at };
  }
  return best;
}

/** Incoming messages after `sinceMs` (newest first), read from the Messages database. Throws a clear error if denied. */
export function readMessages(sinceMs, db = MESSAGES_DB) {
  const since = Math.round((sinceMs - APPLE_EPOCH_MS) * 1e6); // nanoseconds, the newer format
  const sql = `SELECT m.ROWID AS id, m.text AS text, hex(m.attributedBody) AS ab, m.date AS date, m.is_from_me AS is_from_me
    FROM message m WHERE m.is_from_me = 0 AND m.date > ${since} ORDER BY m.date DESC LIMIT 50;`;
  try {
    const out = execFileSync('sqlite3', ['-readonly', '-json', db, sql], { encoding: 'utf8', timeout: 15000 });
    return out.trim() ? JSON.parse(out) : [];
  } catch (err) {
    const why = String(err.stderr ?? err.message);
    if (/authorization denied|unable to open|Operation not permitted/i.test(why))
      throw new Error(
        `cannot read the Messages database (${db}): give Full Disk Access to the app that runs this (Terminal, or the app you run node from) in System Settings › Privacy & Security, then run it again`,
      );
    throw new Error(`cannot read the Messages database: ${why.trim().slice(0, 200)}`);
  }
}

/**
 * Waits for a code that arrives after `sinceMs`: polls the Messages database every `pollMs` until `timeoutMs`.
 * Returns { code, at } (the code is not logged here), or null on timeout.
 */
export async function waitForCode({ sinceMs, timeoutMs = 180000, pollMs = 2000, read = readMessages } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const found = latestCode(read(sinceMs), sinceMs);
    if (found) return found;
    if (Date.now() >= end) return null;
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
