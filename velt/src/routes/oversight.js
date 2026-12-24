// Admin oversight: per-account restrictions, chat access and records for legal orders.
// Every use is written to the audit log, which cannot be edited. There is no government login:
// an admin answers each legal order for one named account.
import crypto from 'node:crypto';
import { route } from '../http.js';
import { get, all, run, tx, now } from '../db.js';
import { fail, text, reasonText, int, userById, publicUser } from '../util.js';
import { sessionHash, clientIp } from '../auth.js';
import { recordBrowserError } from '../errorlog.js';
import { rateLimit } from '../security.js';
import { notify, audit } from '../notify.js';
import { checkCode } from '../totp.js';
import { balances } from '../ledger.js';
import { disconnect } from '../events.js';
import { runMonitor, lastRun, flags } from '../monitor.js';
import { plugins } from '../plugins.js';

const A = { auth: 'admin' };
const person = (params) => userById(int(params.id)) || fail(404, 'User not found');

/* ---------- restrictions short of a ban ---------- */
route('POST', '/api/admin/users/:id/mute', A, ({ user, params, body }) => {
  const u = person(params);
  if (u.role === 'admin') fail(409, 'Admins cannot be muted');
  const hours = int(body.hours, 'hours');
  if (hours < 0 || hours > 24 * 365) fail(400, 'Hours must be between 0 and a year');
  const reason = reasonText(body.reason);
  const until = hours ? now() + hours * 3600_000 : null;
  run('UPDATE users SET muted_until=? WHERE id=?', until, u.id);
  audit({ adminId: user.id, action: hours ? 'mute_user' : 'unmute_user', targetType: 'user', targetId: u.id, newValue: { hours }, reason });
  notify(u.id, 'moderation', hours ? `You cannot post, comment or message for ${hours} hours. Reason: ${reason}` : 'You can post, comment and message again');
  return { mutedUntil: until };
});
route('POST', '/api/admin/users/:id/logout', A, ({ user, params }) => {
  const u = person(params);
  run('DELETE FROM sessions WHERE user_id=?', u.id);
  disconnect(u.id);
  audit({ adminId: user.id, action: 'force_logout', targetType: 'user', targetId: u.id });
  return { ok: true };
});

/* ---------- chat access ---------- */
// Opening chats needs a written reason and the admin's own two-step code. The site then makes a random pass,
// keeps it in memory, never sends it anywhere, and drops it after ten minutes or a restart.
const passes = new Map();
const passKey = (req, userId) => `${sessionHash(req)}:${userId}`;
function requirePass(req, userId) {
  const pass = passes.get(passKey(req, userId));
  if (!pass || pass.expires < now()) fail(423, 'Chats are locked. Open them again with a reason and your code.');
}

route('POST', '/api/admin/users/:id/chats/open', A, ({ req, user, params, body }) => {
  const u = person(params);
  const reason = text(body.reason, { name: 'A reason', min: 10, max: 500 });
  if (!user.totp_secret) fail(409, 'Turn on two-step login for your own account first (Security in the menu)');
  rateLimit('login', `chats:${user.id}`, 60_000);
  const step = checkCode(user.totp_secret, body.code, user.totp_last);
  if (!step) fail(403, 'That code is wrong or already used. Wait for the next one in your app.');
  run('UPDATE users SET totp_last=? WHERE id=?', step, user.id);
  passes.set(passKey(req, u.id), { pass: crypto.randomBytes(32), expires: now() + 10 * 60_000 });
  audit({ adminId: user.id, action: 'chats_opened', targetType: 'user', targetId: u.id, reason });
  return { minutes: 10 };
});

const conversation = (a, b) => all(`SELECT id, from_id AS fromId, body, video_id AS postId, created_at AS createdAt, removed_at AS removedAt FROM messages
  WHERE (from_id=? AND to_id=?) OR (from_id=? AND to_id=?) ORDER BY id`, a, b, b, a);
const partners = (id) => all(`SELECT DISTINCT CASE WHEN from_id=? THEN to_id ELSE from_id END AS id FROM messages WHERE from_id=? OR to_id=?`, id, id, id).map((r) => r.id);

route('GET', '/api/admin/users/:id/chats', A, ({ req, params }) => {
  const u = person(params);
  requirePass(req, u.id);
  return { chats: partners(u.id).map((id) => ({ user: publicUser(userById(id)), messages: conversation(u.id, id).length })) };
});
route('GET', '/api/admin/users/:id/chats/:other', A, ({ req, user, params }) => {
  const u = person(params);
  requirePass(req, u.id);
  const other = userById(int(params.other)) || fail(404, 'User not found');
  audit({ adminId: user.id, action: 'chat_read', targetType: 'user', targetId: u.id, newValue: { with: other.username } });
  return { user: publicUser(u), other: publicUser(other), messages: conversation(u.id, other.id) };
});

/* ---------- records for a legal order ---------- */
route('POST', '/api/admin/users/:id/records', A, ({ req, user, params, body }) => {
  const u = person(params);
  const authority = text(body.authority, { name: 'Authority', min: 3, max: 200 });
  const reference = text(body.reference, { name: 'Order reference number', min: 3, max: 100 });
  const reason = text(body.reason, { name: 'What the order asks for', min: 10, max: 1000 });
  if (body.messages) requirePass(req, u.id);
  const rows = (sql) => all(sql, u.id);
  const records = {
    order: { authority, reference, reason, producedBy: user.username, producedAt: new Date(now()).toISOString() },
    account: { id: u.id, username: u.username, email: u.email, displayName: u.display_name, bio: u.bio, website: u.website, createdAt: u.created_at, signupIp: u.signup_ip, banned: !!u.banned_at, ...balances(u.id) },
    logins: rows('SELECT ip, agent, created_at FROM sessions WHERE user_id=?'),
    activity: rows('SELECT type, ip, target_id, created_at FROM actions WHERE user_id=?'),
    posts: rows('SELECT id, kind, caption, status, file, created_at FROM videos WHERE user_id=?'),
    comments: rows('SELECT id, video_id, body, ip, created_at, deleted_at FROM comments WHERE user_id=?'),
    wallet: rows('SELECT amount_cents, bucket, reason, note, created_at FROM ledger WHERE user_id=?'),
    payouts: rows('SELECT amount_cents, network, address, status, tx_hash, created_at FROM payouts WHERE user_id=?'),
    bans: rows('SELECT source, rule, reason, created_at, lifted_at FROM bans WHERE user_id=?'),
    messages: body.messages ? partners(u.id).map((id) => ({ with: userById(id)?.username, messages: conversation(u.id, id) })) : 'not included',
  };
  tx(() => audit({ adminId: user.id, action: 'records_produced', targetType: 'user', targetId: u.id, newValue: { authority, reference, messages: !!body.messages }, reason }));
  return records;
});

/* ---------- the monitor ---------- */
const monitorView = () => ({ ...lastRun(), flags: flags(), words: all('SELECT word FROM watch_words ORDER BY word').map((w) => w.word), plugins: plugins.map((p) => ({ file: p.file, name: p.name, error: p.error })) });
route('GET', '/api/admin/monitor', A, () => monitorView());
route('POST', '/api/admin/monitor/run', A, async () => { await runMonitor(); return monitorView(); });
route('POST', '/api/client-error', {}, ({ req, body }) => {
  rateLimit('clienterr', clientIp(req), 60_000);
  recordBrowserError(body.where, body.message);
  return { ok: true };
});
route('POST', '/api/admin/flags/:id/dismiss', A, ({ user, params }) => {
  run('UPDATE flags SET dismissed_at=? WHERE id=?', now(), int(params.id));
  audit({ adminId: user.id, action: 'flag_dismissed', targetId: int(params.id) });
  return { ok: true };
});
route('PUT', '/api/admin/watch-words', A, ({ user, body }) => {
  const word = text(body.word, { name: 'Word', min: 2, max: 60 }).toLowerCase();
  if (body.remove) run('DELETE FROM watch_words WHERE word=?', word);
  else run('INSERT OR IGNORE INTO watch_words(word) VALUES(?)', word);
  audit({ adminId: user.id, action: body.remove ? 'watch_word_removed' : 'watch_word_added', newValue: word });
  return { ok: true };
});
