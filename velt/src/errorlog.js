// Errors are written to data/errors.log so they survive a restart and can be read after a crash.
import fs from 'node:fs';
import path from 'node:path';
import { DATA } from './config.js';

const FILE = path.join(DATA, 'errors.log');
export const errors = [];
try {
  for (const line of fs.readFileSync(FILE, 'utf8').trim().split('\n').slice(-50)) errors.unshift(JSON.parse(line));
} catch { /* no log yet */ }

export function recordError(where, err) {
  const entry = { at: Date.now(), where: String(where).slice(0, 120), message: String(err?.message || err).slice(0, 300), stack: String(err?.stack || '').slice(0, 1500) };
  errors.unshift(entry);
  errors.length = Math.min(errors.length, 50);
  try {
    if (fs.existsSync(FILE) && fs.statSync(FILE).size > 1024 * 1024) fs.renameSync(FILE, `${FILE}.old`);
    fs.appendFileSync(FILE, `${JSON.stringify(entry)}\n`);
  } catch { /* a full disk must not take the site down */ }
}

// Reports from people's browsers are kept apart: anyone can send one, so they never count against health.
export const browserErrors = [];
export function recordBrowserError(where, message) {
  const text = String(message ?? '').slice(0, 300);
  if (!text) return;
  const same = browserErrors.find((e) => e.message === text);
  if (same) { same.times += 1; same.at = Date.now(); return; }
  browserErrors.unshift({ at: Date.now(), where: String(where ?? '').slice(0, 120), message: text, times: 1 });
  browserErrors.length = Math.min(browserErrors.length, 50);
}
