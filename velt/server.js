import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { PORT, HOST, PUBLIC_DIR, DATA, TRUST_PROXY } from './src/config.js';
import { match, readJson, sendJson, sendFile } from './src/http.js';
import { readSession } from './src/auth.js';
import { HttpError } from './src/util.js';
import { get } from './src/db.js';
import { setting } from './src/settings.js';
import { startBackupTimer } from './src/backup.js';
import { startCloudflarePoller } from './src/cloudflare.js';
import './src/routes/accounts.js';
import './src/routes/videos.js';
import './src/routes/money.js';
import './src/routes/messaging.js';
import './src/routes/reports.js';
import './src/routes/discover.js';
import './src/routes/account.js';
import './src/routes/ads.js';
import './src/routes/oversight.js';
import './src/routes/email.js';
import { startMonitor, recordError } from './src/monitor.js';
import { ensureBot } from './src/routes/admin.js';

const STATIC = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/ui.js': ['ui.js', 'text/javascript'], '/posts.js': ['posts.js', 'text/javascript'], '/maker.js': ['maker.js', 'text/javascript'], '/fx.js': ['fx.js', 'text/javascript'], '/admin.js': ['admin.js', 'text/javascript'], '/styles.css': ['styles.css', 'text/css'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  ...Object.fromEntries([180, 192, 512].map((n) => [`/art/icon-${n}.png`, [`art/icon-${n}.png`, 'image/png']])),
  ...Object.fromEntries(['logo', 'empty-feed', 'empty-inbox', 'empty-saved', 'hero'].map((n) => [`/art/${n}.svg`, [`art/${n}.svg`, 'image/svg+xml']])) };
// What the admin can switch off site-wide, and what a muted account cannot do.
const SWITCHES = [
  [/^\/api\/register$/, 'signups_open', 'New sign-ups are closed'],
  [/^\/api\/uploads/, 'uploads_enabled', 'Posting is switched off right now'],
  [/^\/api\/videos\/\d+\/comments$/, 'comments_enabled', 'Comments are switched off right now'],
  [/^\/api\/chats\//, 'chat_enabled', 'Messages are switched off right now'],
  [/^\/api\/(wallet\/(tip|payout)|videos\/\d+\/unlock)$/, 'payments_enabled', 'Payments are switched off right now'],
];
const MUTED = /^\/api\/(uploads|chats\/|videos\/\d+\/comments$)/;

const CSP = "default-src 'self'; media-src 'self' blob: https:; connect-src 'self' https:; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

function sameOrigin(req) {
  if (req.headers['x-velt'] !== '1') return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://velt');
  const { pathname } = url;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  if (req.socket.encrypted || (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https')) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  const method = req.method === 'HEAD' ? 'GET' : req.method;

  if (method === 'GET' && STATIC[pathname]) {
    const [file, type] = STATIC[pathname];
    return sendFile(req, res, path.join(PUBLIC_DIR, file), type.startsWith('image/png') ? type : `${type}; charset=utf-8`, { 'Cache-Control': 'no-cache' });
  }
  if (method === 'GET' && pathname === '/admin') {
    const s = readSession(req);
    if (s?.user.role !== 'admin') {
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><title>403</title><p>403: administrators only. <a href="/">Back</a></p>');
    }
    return sendFile(req, res, path.join(PUBLIC_DIR, 'admin.html'), 'text/html; charset=utf-8', { 'Cache-Control': 'no-store' });
  }

  const r = match(method, pathname);
  if (!r) {
    // Unknown admin and bot paths still answer 403 to everyone but admins.
    if (/^\/api\/(admin|bot)(\/|$)/.test(pathname) && readSession(req)?.user.role !== 'admin') throw new HttpError(403, 'Administrators only');
    throw new HttpError(404, 'Not found');
  }
  const changing = method !== 'GET';
  if (changing && !sameOrigin(req)) throw new HttpError(403, 'Cross-site request refused');

  const session = readSession(req);
  const user = session && !session.appealOnly ? session.user : null;
  if (r.auth === 'admin' && user?.role !== 'admin') throw new HttpError(403, 'Administrators only');
  if (r.auth === 'user' && !user) throw new HttpError(session ? 403 : 401, session ? 'This account is banned. You can only request a review.' : 'Please log in');
  if (r.auth === 'appeal' && !session) throw new HttpError(401, 'Please log in');

  if (changing && session?.user.role !== 'admin') {
    const off = SWITCHES.find(([path, name]) => path.test(pathname) && !setting(name));
    if (off) throw new HttpError(503, off[2]);
    if (user && user.muted_until > Date.now() && MUTED.test(pathname)) throw new HttpError(403, 'An admin has paused posting, commenting and messages on your account for now');
  }

  const always = ['/api/bootstrap', '/api/login', '/api/logout', '/api/setup', '/api/cases', '/api/review-requests'];
  if (setting('maintenance_mode') && session?.user.role !== 'admin' && !always.includes(pathname)) throw new HttpError(503, `${setting('site_name')} is in maintenance mode`);
  if (session?.appealOnly && !['/api/bootstrap', '/api/logout', '/api/login', '/api/cases', '/api/review-requests'].includes(pathname))
    throw new HttpError(403, 'This account is banned. You can only request a review.');

  const ctx = { req, res, params: r.params, query: url.searchParams, user: r.auth === 'appeal' ? session.user : user, body: {} };
  if (changing && !r.raw) ctx.body = await readJson(req);
  const out = await r.handler(ctx);
  if (out !== undefined && !res.headersSent) sendJson(res, 200, out);
}

export const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) { console.error(req.method, req.url, err); recordError(`${req.method} ${String(req.url).split('?')[0]}`, err); }
    if (res.headersSent) return res.destroy();
    // Drain what is left of a refused upload so the browser can read the error.
    if (!req.complete) { req.resume(); res.setHeader('Connection', 'close'); }
    sendJson(res, status, { error: status === 500 ? 'Something went wrong' : err.message });
  });
});

// A crash is written down, then the process ends so the supervisor starts a clean one.
for (const event of ['uncaughtException', 'unhandledRejection']) {
  process.on(event, (err) => { recordError(event, err); console.error(err); process.exit(1); });
}

ensureBot();
startBackupTimer();
startMonitor();
startCloudflarePoller();
server.listen(PORT, HOST, () => {
  const lan = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => `http://${i.address}:${PORT}`);
  console.log(`\n${setting('site_name')} is running.`);
  console.log(`  This computer:  http://localhost:${PORT}`);
  if (HOST === '0.0.0.0' && lan.length) console.log(`  Your network:   ${lan.join('  ')}`);
  console.log(`  Data folder:    ${DATA}`);
  if (!get("SELECT 1 FROM users WHERE role='admin'")) console.log('  First run: open the address for this computer and create your admin account.\n');
});
