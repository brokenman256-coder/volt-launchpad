// Account safety (password, two-step login, devices, deletion), profile badges and site announcements.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { route } from '../http.js';
import { get, all, run, tx, now } from '../db.js';
import { VIDEO_DIR, AVATAR_DIR } from '../config.js';
import { fail, text, int, userByName } from '../util.js';
import { hashPassword, verifyPassword, sessionHash, endSession } from '../auth.js';
import { rateLimit } from '../security.js';
import { setting } from '../settings.js';
import { notify, audit } from '../notify.js';
import { balances } from '../ledger.js';
import { canSeeOwner, blockedEither, isAdmin } from '../social.js';
import { newSecret, checkCode } from '../totp.js';
import { disconnect } from '../events.js';

const U = { auth: 'user' };
const A = { auth: 'admin' };
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');

/** Sensitive changes ask for the password again, so a borrowed open phone is not enough. */
async function confirmPassword(user, password) {
  rateLimit('login', `confirm:${user.id}`, 60_000);
  if (!(await verifyPassword(password, user.pass_hash))) fail(403, 'Your password is not correct');
}

route('POST', '/api/password', U, async ({ req, user, body }) => {
  await confirmPassword(user, body.current);
  const hash = await hashPassword(body.next);
  run('UPDATE users SET pass_hash=? WHERE id=?', hash, user.id);
  run('DELETE FROM sessions WHERE user_id=? AND token_hash<>?', user.id, sessionHash(req));
  notify(user.id, 'security', 'Your password was changed and other devices were logged out', { link: '#/security' });
  return { ok: true };
});

route('GET', '/api/sessions', U, ({ req, user }) => ({
  twoFactor: !!user.totp_secret,
  sessions: all('SELECT token_hash,created_at,ip,agent FROM sessions WHERE user_id=? AND expires_at>? ORDER BY created_at DESC', user.id, now())
    .map((s) => ({ current: s.token_hash === sessionHash(req), createdAt: s.created_at, ip: s.ip, agent: s.agent || '' })),
}));
route('POST', '/api/sessions/logout-others', U, ({ req, user }) => {
  run('DELETE FROM sessions WHERE user_id=? AND token_hash<>?', user.id, sessionHash(req));
  disconnect(user.id);
  return { ok: true };
});

route('POST', '/api/2fa/start', U, async ({ user, body }) => {
  await confirmPassword(user, body.password);
  if (user.totp_secret) fail(409, 'Two-step login is already on');
  const secret = newSecret();
  run('UPDATE users SET totp_pending=? WHERE id=?', secret, user.id);
  const label = encodeURIComponent(`${setting('site_name')}:${user.username}`);
  return { secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(setting('site_name'))}` };
});
route('POST', '/api/2fa/enable', U, ({ user, body }) => {
  rateLimit('login', `2fa:${user.id}`, 60_000);
  const step = user.totp_pending && checkCode(user.totp_pending, body.code);
  if (!step) fail(400, 'That code is not right. Check the time on your phone and try the newest code.');
  const codes = Array.from({ length: 8 }, () => crypto.randomBytes(5).toString('hex'));
  run('UPDATE users SET totp_secret=totp_pending, totp_pending=NULL, totp_last=?, recovery=? WHERE id=?', step, JSON.stringify(codes.map(sha)), user.id);
  notify(user.id, 'security', 'Two-step login is now on', { link: '#/security' });
  return { recoveryCodes: codes };
});
export const clearTwoFactor = (id) => run('UPDATE users SET totp_secret=NULL, totp_pending=NULL, recovery=NULL, totp_last=0 WHERE id=?', id);
route('POST', '/api/2fa/disable', U, async ({ user, body }) => {
  await confirmPassword(user, body.password);
  clearTwoFactor(user.id);
  notify(user.id, 'security', 'Two-step login was turned off', { link: '#/security' });
  return { ok: true };
});
route('POST', '/api/admin/users/:id/2fa-off', A, ({ user, params, body }) => {
  const id = int(params.id);
  const reason = text(body.reason, { name: 'Reason', min: 1, max: 500 });
  clearTwoFactor(id);
  audit({ adminId: user.id, action: '2fa_reset', targetType: 'user', targetId: id, reason });
  return { ok: true };
});

/** Removes the person's content and personal details. Money rows stay, because the ledger is never edited. */
route('POST', '/api/account/delete', U, async ({ req, res, user, body }) => {
  await confirmPassword(user, body.password);
  if (user.role === 'admin') fail(403, 'Remove the admin role first; a site should not lose its admin by accident');
  const media = [];
  tx(() => {
    const money = balances(user.id);
    if (money.locked > 0) fail(409, 'A withdrawal is still waiting. Delete the account after it is finished.');
    if (money.available >= setting('min_payout_cents')) fail(409, 'You still have money in your wallet. Withdraw it first.');
    const id = user.id;
    // Files under an open report are kept so the report can still be judged.
    const posts = all(`SELECT id,file FROM videos WHERE user_id=? AND NOT EXISTS(SELECT 1 FROM reports r WHERE r.target_type='video' AND r.target_id=videos.id AND r.status IN ('open','in_review'))`, id);
    for (const v of posts) {
      media.push(v.file, ...all('SELECT file FROM post_media WHERE video_id=?', v.id).map((m) => m.file));
      run('DELETE FROM post_media WHERE video_id=?', v.id);
    }
    run("UPDATE videos SET status='deleted', caption='' WHERE user_id=?", id);
    run('UPDATE comments SET deleted_at=?, deleted_by=? WHERE user_id=? AND deleted_at IS NULL', now(), id, id);
    run('UPDATE messages SET removed_at=?, body=? WHERE from_id=? AND removed_at IS NULL', now(), '', id);
    for (const sql of ['DELETE FROM reactions WHERE user_id=?', 'DELETE FROM saves WHERE user_id=?', 'DELETE FROM comment_likes WHERE user_id=?',
      'DELETE FROM watches WHERE user_id=?', 'DELETE FROM interest_visits WHERE user_id=?', 'DELETE FROM screen_time WHERE user_id=?', 'DELETE FROM flags WHERE user_id=?', 'DELETE FROM email_requests WHERE user_id=?', 'UPDATE users SET email=NULL WHERE id=?', 'DELETE FROM hidden_posts WHERE user_id=?', 'DELETE FROM poll_votes WHERE user_id=?', 'DELETE FROM notifications WHERE user_id=?', 'DELETE FROM sessions WHERE user_id=?']) run(sql, id);
    run('DELETE FROM follows WHERE follower_id=? OR followee_id=?', id, id);
    run('DELETE FROM follow_requests WHERE follower_id=? OR followee_id=?', id, id);
    if (user.avatar) fs.rmSync(path.join(AVATAR_DIR, user.avatar), { force: true });
    run(`UPDATE users SET username=?, display_name='Deleted account', bio='', website='', avatar=NULL, pass_hash=NULL, is_private=0,
      totp_secret=NULL, totp_pending=NULL, recovery=NULL, deleted_at=? WHERE id=?`, `deleted_${id}`, now(), id);
    audit({ actor: 'user', action: 'account_deleted', targetType: 'user', targetId: id });
  });
  for (const file of media) if (file) fs.rmSync(path.join(VIDEO_DIR, file), { force: true });
  disconnect(user.id);
  endSession(req, res);
  return { ok: true };
});

/* ---------- badges, counted from real rows ---------- */
route('GET', '/api/users/:name/badges', {}, ({ user, params }) => {
  const u = userByName(params.name);
  if (!u || u.deleted_at || (!isAdmin(user) && (u.banned_at || !canSeeOwner(u, user) || blockedEither(user?.id, u.id)))) return { badges: [] };
  const n = (sql) => get(sql, u.id).n;
  const posts = n("SELECT COUNT(*) n FROM videos WHERE user_id=? AND status='active' AND kind<>'story'");
  const likes = n("SELECT COUNT(*) n FROM reactions r JOIN videos v ON v.id=r.video_id JOIN users x ON x.id=r.user_id AND x.banned_at IS NULL WHERE v.user_id=? AND v.status='active' AND r.kind='like'");
  const views = n("SELECT COUNT(*) n FROM views w JOIN videos v ON v.id=w.video_id WHERE v.user_id=?");
  const days = new Set(all("SELECT DISTINCT CAST(created_at/86400000 AS INTEGER) d FROM videos WHERE user_id=? AND status<>'uploading'", u.id).map((r) => r.d));
  let day = Math.floor(now() / 86400_000), streak = 0;
  if (!days.has(day)) day -= 1;
  while (days.has(day - streak)) streak += 1;
  const badges = [];
  const top = (value, steps) => { const hit = steps.filter(([min]) => value >= min).pop(); if (hit) badges.push({ icon: hit[1], name: hit[2] }); };
  top(streak, [[2, '🔥', `${streak}-day streak`]]);
  top(posts, [[1, '🌱', 'First post'], [10, '🎬', '10 posts'], [50, '🏆', '50 posts']]);
  top(likes, [[10, '✨', '10 likes'], [100, '💫', '100 likes'], [1000, '🌟', '1,000 likes']]);
  top(views, [[100, '👀', '100 views'], [1000, '🚀', '1,000 views'], [10000, '🛰️', '10,000 views']]);
  return { badges };
});

/* ---------- announcements from the admin to everyone ---------- */
route('GET', '/api/announcement', {}, () => ({ announcement: get('SELECT id,text,created_at AS createdAt FROM announcements WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1') || null }));
route('GET', '/api/admin/announcements', A, () => ({ announcements: all('SELECT id,text,created_at AS createdAt,ended_at AS endedAt FROM announcements ORDER BY id DESC LIMIT 100') }));
route('POST', '/api/admin/announcements', A, ({ user, body }) => {
  const message = text(body.text, { name: 'Announcement', min: 1, max: 300 });
  tx(() => {
    run('UPDATE announcements SET ended_at=? WHERE ended_at IS NULL', now());
    run('INSERT INTO announcements(text,created_at) VALUES(?,?)', message, now());
    audit({ adminId: user.id, action: 'announcement', newValue: message });
  });
  return { ok: true };
});
route('POST', '/api/admin/announcements/:id/end', A, ({ user, params }) => {
  run('UPDATE announcements SET ended_at=? WHERE id=? AND ended_at IS NULL', now(), int(params.id));
  audit({ adminId: user.id, action: 'announcement_ended', targetId: int(params.id) });
  return { ok: true };
});
