import { get } from './db.js';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export const fail = (status, message) => {
  throw new HttpError(status, message);
};

export function text(value, { name = 'field', min = 0, max = 500 } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') fail(400, `${name} must be text`);
  // Strip control characters except newline and tab.
  const out = value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  if (out.length < min) fail(400, min === 1 ? `${name} is required` : `${name} must be at least ${min} characters`);
  if (out.length > max) fail(400, `${name} must be at most ${max} characters`);
  return out;
}

export const reasonText = (v) => text(v, { name: 'A reason', min: 1, max: 500 });

export function int(value, name = 'id') {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) fail(400, `${name} must be a whole number`);
  return n;
}

/** "12.34" -> 1234 using string math only, never floating point. */
export function dollarsToCents(value) {
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(String(value ?? '').trim());
  if (!m) fail(400, 'Enter a dollar amount like 12 or 12.34');
  return Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0'));
}

export const fmtUsd = (cents) =>
  `${cents < 0 ? '-' : ''}$${Math.trunc(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, '0')}`;

export function username(value) {
  const v = text(value, { name: 'Username', min: 3, max: 24 });
  if (!/^[a-zA-Z0-9_.]+$/.test(v)) fail(400, 'Username can use letters, numbers, dot and underscore');
  return v.toLowerCase();
}

export function website(value) {
  const v = text(value, { name: 'Website', max: 200 });
  if (!v) return '';
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
  } catch {
    fail(400, 'Website is not a valid address');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') fail(400, 'Website must be http or https');
  return url.href;
}

export const userById = (id) => get('SELECT * FROM users WHERE id=?', id);
export const userByName = (name) => get('SELECT * FROM users WHERE username=?', String(name ?? ''));
export const publicUser = (u) => u && ({
  id: u.id, username: u.username, displayName: u.display_name, avatar: u.avatar ? `/media/avatar/${u.avatar}` : null,
  isBot: !!u.is_bot,
});
