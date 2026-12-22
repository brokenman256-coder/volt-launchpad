// The security bot. It is the only automatic way an account gets banned.
import { get, all, run, tx, now } from './db.js';
import { setting } from './settings.js';
import { notifyAdmins, audit } from './notify.js';
import { disconnect } from './events.js';
import { backupSoon } from './backup.js';
import { userById, fail } from './util.js';

/** Ban a user: ends every session, marks the account, and hides its videos (queries filter on banned_at). */
export function banUser(userId, { source, rule = null, reason, adminId = null }) {
  return tx(() => {
    const u = userById(userId);
    if (!u || u.banned_at) return null;
    const t = now();
    run('UPDATE users SET banned_at=? WHERE id=?', t, userId);
    run('DELETE FROM sessions WHERE user_id=?', userId);
    const banId = Number(run('INSERT INTO bans(user_id,source,rule,reason,admin_id,created_at) VALUES(?,?,?,?,?,?)',
      userId, source, rule, reason, adminId, t).lastInsertRowid);
    audit({ actor: source === 'security_bot' ? 'security_bot' : 'admin', adminId, action: 'ban_user', targetType: 'user', targetId: userId,
      oldValue: { banned: false }, newValue: { banned: true, rule }, reason });
    disconnect(userId);
    backupSoon('ban');
    return banId;
  });
}

export function unbanUser(userId, adminId, reason) {
  tx(() => {
    const u = userById(userId);
    if (!u?.banned_at) fail(409, 'That account is not banned');
    run('UPDATE users SET banned_at=NULL WHERE id=?', userId);
    run('UPDATE bans SET lifted_at=?, lifted_by=? WHERE user_id=? AND lifted_at IS NULL', now(), adminId, userId);
    run('DELETE FROM sessions WHERE user_id=?', userId);
    // Start the sliding windows over so old activity does not re-ban instantly.
    run('DELETE FROM actions WHERE user_id=?', userId);
    audit({ adminId, action: 'unban_user', targetType: 'user', targetId: userId, oldValue: { banned: true }, newValue: { banned: false }, reason });
  });
}

export const record = (type, userId, ip, targetId = null) =>
  run('INSERT INTO actions(user_id,ip,type,target_id,created_at) VALUES(?,?,?,?,?)', userId, ip, type, targetId, now());

const count = (column, value, type, since) =>
  get(`SELECT COUNT(*) n FROM actions WHERE type=? AND ${column}=? AND created_at>?`, type, value, since).n;

function trip(userId, ip, rule, detail) {
  const u = userById(userId);
  if (!u) return;
  // Admins are never auto-banned: only an admin can undo a ban, so that would lock the owner out.
  if (u.role === 'admin' || u.is_bot) {
    run('INSERT INTO security_log(user_id,ip,rule,detail,created_at) VALUES(?,?,?,?,?)', userId, ip, rule, `${detail} (not banned: ${u.is_bot ? 'bot' : 'admin'} account)`, now());
    return;
  }
  const banId = banUser(userId, { source: 'security_bot', rule, reason: detail });
  if (!banId) return;
  run('INSERT INTO security_log(user_id,ip,rule,detail,ban_id,created_at) VALUES(?,?,?,?,?,?)', userId, ip, rule, detail, banId, now());
  notifyAdmins('security', `Security bot banned @${u.username}: ${detail}`, '/admin#security');
}

const isNew = (u) => now() - u.created_at < setting('sec_new_account_hours') * 3600_000;

/**
 * Call for every like, dislike or follow a user adds. Returns true if the account was just banned.
 * targetUserId is the account being liked or followed.
 */
export function checkEngagement(user, ip, type, targetUserId) {
  record(type, user.id, ip, targetUserId);
  const windowSec = setting('sec_window_seconds');
  const since = now() - windowSec * 1000;
  const max = setting(`sec_${type}_max`);
  const byUser = count('user_id', user.id, type, since);
  const byIp = count('ip', ip, type, since);
  let hit = null;
  if (byUser > max) hit = ['too_many_' + type, `${byUser} ${type}s in ${windowSec}s from one account (limit ${max})`];
  else if (byIp > max * setting('sec_ip_multiplier')) hit = ['ip_too_many_' + type, `${byIp} ${type}s in ${windowSec}s from one IP (limit ${max * setting('sec_ip_multiplier')})`];
  if (!hit && isNew(user) && type !== 'dislike') {
    const burst = count('user_id', user.id, 'like', since) + count('user_id', user.id, 'follow', since);
    if (burst > setting('sec_new_burst_max')) hit = ['new_account_burst', `New account made ${burst} likes and follows in ${windowSec}s (limit ${setting('sec_new_burst_max')})`];
  }
  if (!hit && isNew(user) && type !== 'dislike') {
    const ringSince = now() - setting('sec_ring_window_minutes') * 60_000;
    const ring = all(`SELECT DISTINCT a.target_id FROM actions a JOIN users t ON t.id=a.target_id
      WHERE a.user_id=? AND a.type IN ('like','follow') AND a.created_at>? AND t.created_at>?`,
      user.id, ringSince, now() - setting('sec_new_account_hours') * 3600_000).length;
    if (ring >= setting('sec_ring_size')) hit = ['new_account_ring', `New account liked or followed ${ring} other brand-new accounts`];
  }
  if (!hit) return false;
  trip(user.id, ip, hit[0], hit[1]);
  return !!userById(user.id).banned_at;
}

export function checkSignup(userId, ip) {
  record('signup', userId, ip);
  const minutes = setting('sec_signup_window_minutes');
  const n = count('ip', ip, 'signup', now() - minutes * 60_000);
  if (n <= setting('sec_signup_max_per_ip')) return false;
  trip(userId, ip, 'signup_burst', `${n} accounts created from one IP in ${minutes} minutes (limit ${setting('sec_signup_max_per_ip')})`);
  return true;
}

export function checkFailedLogin(user, ip) {
  record('login_fail', user?.id ?? null, ip);
  if (!user) return;
  const since = now() - setting('sec_login_window_minutes') * 60_000;
  const byUser = count('user_id', user.id, 'login_fail', since);
  const byIp = count('ip', ip, 'login_fail', since);
  if (byUser >= setting('sec_login_fail_max')) trip(user.id, ip, 'failed_logins', `${byUser} failed logins on this account`);
  else if (byIp >= setting('sec_login_fail_ip_max')) trip(user.id, ip, 'failed_logins_ip', `${byIp} failed logins from one IP`);
}

/** True when this IP (or an admin account, which is never banned) must wait before trying again. */
export function loginBlocked(user, ip) {
  const since = now() - setting('sec_login_window_minutes') * 60_000;
  if (count('ip', ip, 'login_fail', since) >= setting('sec_login_fail_ip_max')) return true;
  return user?.role === 'admin' && get('SELECT COUNT(*) n FROM actions WHERE type=? AND user_id=? AND ip=? AND created_at>?', 'login_fail', user.id, ip, since).n >= setting('sec_login_fail_max');
}

const buckets = new Map();
/** In-memory sliding-window rate limit. */
export function rateLimit(name, key, windowMs) {
  const id = `${name}:${key}`;
  const t = now();
  const hits = (buckets.get(id) || []).filter((h) => h > t - windowMs);
  if (hits.length >= setting(`rl_${name}`)) fail(429, 'Too many requests. Wait a moment and try again.');
  hits.push(t);
  buckets.set(id, hits);
}
setInterval(() => {
  for (const [k, v] of buckets) if (!v.length || v[v.length - 1] < now() - 3600_000) buckets.delete(k);
  run('DELETE FROM actions WHERE created_at<?', now() - 48 * 3600_000);
  run('DELETE FROM sessions WHERE expires_at<?', now());
}, 600_000).unref();
