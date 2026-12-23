import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { get, run, now } from './db.js';
import { TRUST_PROXY } from './config.js';
import { fail } from './util.js';

const scrypt = promisify(crypto.scrypt);
const COOKIE = 'velt_s';
const DAY = 86400_000;

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) fail(400, 'Password must be 8 to 200 characters');
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

const DUMMY = `scrypt$${crypto.randomBytes(16).toString('base64')}$${crypto.randomBytes(64).toString('base64')}`;
export async function verifyPassword(password, stored) {
  const [, salt, key] = (stored || DUMMY).split('$');
  const want = Buffer.from(key, 'base64');
  const got = await scrypt(String(password ?? '').slice(0, 200), Buffer.from(salt, 'base64'), 64, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(want, got) && !!stored;
}

const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');

export function clientIp(req) {
  if (TRUST_PROXY) {
    const h = req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
    if (h) return String(h).slice(0, 64);
  }
  return req.socket.remoteAddress || 'unknown';
}

const token = (req) => new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]+)`).exec(req.headers.cookie || '')?.[1];

function cookie(req, res, value, maxAge) {
  const secure = req.socket.encrypted || (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https') ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`);
}

/** appealOnly sessions belong to banned users and can reach the review-request screens only. */
export function startSession(req, res, userId, appealOnly = false) {
  endSession(req, res);
  const value = crypto.randomBytes(32).toString('base64url');
  const life = appealOnly ? DAY : 30 * DAY;
  run('INSERT INTO sessions(token_hash,user_id,appeal_only,created_at,expires_at,ip,agent) VALUES(?,?,?,?,?,?,?)',
    sha(value), userId, appealOnly ? 1 : 0, now(), now() + life, clientIp(req), String(req.headers['user-agent'] || '').slice(0, 200));
  cookie(req, res, value, life / 1000);
}

export const sessionHash = (req) => { const t = token(req); return t ? sha(t) : ''; };

export function endSession(req, res) {
  const t = token(req);
  if (t) run('DELETE FROM sessions WHERE token_hash=?', sha(t));
  cookie(req, res, '', 0);
}

/** {user, appealOnly} or null */
export function readSession(req) {
  const t = token(req);
  if (!t) return null;
  const s = get('SELECT * FROM sessions WHERE token_hash=? AND expires_at>?', sha(t), now());
  if (!s) return null;
  const user = get('SELECT * FROM users WHERE id=?', s.user_id);
  if (!user) return null;
  const appealOnly = !!s.appeal_only;
  // A banned account only ever holds an appeal session; an unbanned one must log in again.
  if (appealOnly !== !!user.banned_at) return null;
  return { user, appealOnly };
}
