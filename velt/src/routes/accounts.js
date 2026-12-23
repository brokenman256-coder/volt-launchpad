import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { route, readToFile } from '../http.js';
import { get, all, run, tx, now } from '../db.js';
import { AVATAR_DIR } from '../config.js';
import { fail, text, username, website, userByName, publicUser } from '../util.js';
import { hashPassword, verifyPassword, startSession, endSession, readSession, clientIp } from '../auth.js';
import { rateLimit, checkSignup, checkFailedLogin, checkEngagement, loginBlocked } from '../security.js';
import { setting } from '../settings.js';
import { notify } from '../notify.js';
import { followerCount, blockedEither, listVideos, videoCard, addEvent, isAdmin, follows, canSeeOwner } from '../social.js';
import { sniffImage } from '../media.js';
import { checkCode } from '../totp.js';
import { noteVisit } from '../recommend.js';
import { mailOn, gmail } from '../mail.js';
import { askByEmail, userByEmail } from './email.js';

const me = (u) => u && ({ ...publicUser(u), email: u.email, bio: u.bio, website: u.website, role: u.role, private: !!u.is_private });

export async function createUser({ name, displayName, password, ip, role = 'user' }) {
  const handle = username(name);
  const display = text(displayName || handle, { name: 'Display name', min: 1, max: 50 });
  const hash = await hashPassword(password);
  if (userByName(handle)) fail(409, 'That username is taken');
  return Number(run('INSERT INTO users(username,display_name,pass_hash,role,created_at,signup_ip) VALUES(?,?,?,?,?,?)',
    handle, display, hash, role, now(), ip).lastInsertRowid);
}

route('GET', '/api/bootstrap', {}, ({ req }) => {
  const s = readSession(req);
  const unread = (sql) => (s && !s.appealOnly ? get(sql, s.user.id).n : 0);
  return {
    needsSetup: !get("SELECT 1 FROM users WHERE role='admin'"),
    siteName: setting('site_name'), maintenance: !!setting('maintenance_mode'),
    mailOn: mailOn(), autoNext: !!setting('flow_autonext'), maxUploadMb: setting('max_upload_mb'), maxVideoSeconds: setting('max_video_seconds'),
    minPayoutCents: setting('min_payout_cents'), payoutFeeCents: setting('payout_fee_cents'),
    me: s ? me(s.user) : null, appealOnly: !!s?.appealOnly,
    unreadMessages: unread('SELECT COUNT(*) n FROM messages WHERE to_id=? AND read_at IS NULL AND removed_at IS NULL'),
    unreadNotifications: unread('SELECT COUNT(*) n FROM notifications WHERE user_id=? AND read_at IS NULL'),
    followRequests: unread('SELECT COUNT(*) n FROM follow_requests r JOIN users u ON u.id=r.follower_id AND u.banned_at IS NULL WHERE r.followee_id=?'),
  };
});

let settingUp = false;
route('POST', '/api/setup', {}, async ({ req, res, body }) => {
  const forwarded = req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip'] || req.headers.forwarded;
  const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  if (!loopback || forwarded) fail(403, 'Setup only works from the computer that runs Velt (open http://localhost)');
  if (settingUp || get("SELECT 1 FROM users WHERE role='admin'")) fail(409, 'An admin already exists');
  settingUp = true;
  try {
    const id = await createUser({ name: body.username, displayName: body.displayName, password: body.password, ip: clientIp(req), role: 'admin' });
    startSession(req, res, id);
    return { ok: true };
  } finally {
    settingUp = false;
  }
});

route('POST', '/api/register', {}, async ({ req, res, body }) => {
  const ip = clientIp(req);
  rateLimit('register', ip, 600_000);
  if (setting('maintenance_mode')) fail(503, 'Velt is in maintenance mode');
  if (!get("SELECT 1 FROM users WHERE role='admin'")) fail(409, 'Velt has not been set up yet');
  if (mailOn()) {
    // No account exists until the owner of the Gmail answers Yes.
    const name = username(body.username);
    const display = text(body.displayName || name, { name: 'Display name', min: 1, max: 50 });
    const email = gmail(body.email);
    const hash = await hashPassword(body.password);
    if (userByName(name)) fail(409, 'That username is taken');
    if (userByEmail(email)) fail(409, 'That Gmail already has an account');
    return askByEmail(req, { kind: 'signup', email, name, data: { display, hash } });
  }
  const id = await createUser({ name: body.username, displayName: body.displayName, password: body.password, ip });
  if (checkSignup(id, ip)) fail(403, 'Too many accounts were created from your network. This account is banned; log in to request a review.');
  startSession(req, res, id);
  return { ok: true };
});

route('POST', '/api/login', {}, async ({ req, res, body }) => {
  const ip = clientIp(req);
  rateLimit('login', ip, 60_000);
  const typed = String(body.username ?? '').trim();
  const user = typed.includes('@') && typed.includes('.') ? userByEmail(gmail(typed)) : userByName(typed);
  if (loginBlocked(user, ip)) fail(429, 'Too many failed logins. Try again later.');
  if (!(await verifyPassword(body.password, user?.is_bot ? null : user?.pass_hash))) {
    checkFailedLogin(user && !user.banned_at && !user.is_bot ? user : null, ip);
    fail(401, 'Wrong username or password');
  }
  const fresh = get('SELECT * FROM users WHERE id=?', user.id);
  if (fresh.totp_secret) {
    // The password was right; a second proof is still needed before any session exists.
    if (!body.code) return { needsCode: true };
    const step = checkCode(fresh.totp_secret, body.code, fresh.totp_last);
    const given = crypto.createHash('sha256').update(String(body.code).trim().toLowerCase()).digest('hex');
    const spare = JSON.parse(fresh.recovery || '[]');
    if (step) run('UPDATE users SET totp_last=? WHERE id=?', step, fresh.id);
    else if (spare.includes(given)) run('UPDATE users SET recovery=? WHERE id=?', JSON.stringify(spare.filter((c) => c !== given)), fresh.id);
    else {
      checkFailedLogin(fresh.banned_at ? null : fresh, ip);
      fail(401, 'That code is not right');
    }
  }
  if (fresh.banned_at) {
    startSession(req, res, fresh.id, true);
    return { ok: true, banned: true };
  }
  run("DELETE FROM actions WHERE type='login_fail' AND user_id=?", fresh.id);
  // Accounts with an authenticator app already gave their second proof above.
  if (mailOn() && fresh.email && !fresh.totp_secret) return askByEmail(req, { kind: 'login', email: fresh.email, userId: fresh.id, name: fresh.username });
  const known = get('SELECT 1 FROM sessions WHERE user_id=? AND ip=?', fresh.id, ip);
  if (!known && get('SELECT 1 FROM sessions WHERE user_id=?', fresh.id)) notify(fresh.id, 'security', `New login from ${ip}. Not you? Change your password.`, { link: '#/security' });
  startSession(req, res, fresh.id);
  return { ok: true };
});

route('POST', '/api/logout', {}, ({ req, res }) => (endSession(req, res), { ok: true }));

export function updateProfile(userId, body) {
  const u = get('SELECT * FROM users WHERE id=?', userId);
  const next = {
    username: body.username === undefined || String(body.username).toLowerCase() === u.username ? u.username : username(body.username),
    display_name: body.displayName === undefined ? u.display_name : text(body.displayName, { name: 'Display name', min: 1, max: 50 }),
    bio: body.bio === undefined ? u.bio : text(body.bio, { name: 'Bio', max: 300 }),
    website: body.website === undefined ? u.website : website(body.website),
  };
  const taken = userByName(next.username);
  if (taken && taken.id !== userId) fail(409, 'That username is taken');
  run('UPDATE users SET username=?, display_name=?, bio=?, website=? WHERE id=?', next.username, next.display_name, next.bio, next.website, userId);
  return { before: { username: u.username, display_name: u.display_name, bio: u.bio, website: u.website }, after: next };
}

export async function saveAvatar(req, userId) {
  const tmp = path.join(AVATAR_DIR, `${crypto.randomUUID()}.part`);
  await readToFile(req, tmp, 2 * 1024 * 1024);
  const head = fs.readFileSync(tmp).subarray(0, 32);
  const ext = sniffImage(head);
  if (!ext) {
    fs.rmSync(tmp, { force: true });
    fail(415, 'Avatar must be a PNG, JPG, GIF or WebP image');
  }
  const name = `${crypto.randomUUID()}.${ext}`;
  fs.renameSync(tmp, path.join(AVATAR_DIR, name));
  run('UPDATE users SET avatar=? WHERE id=?', name, userId);
  return name;
}

function addFollow(follower, target, ip) {
  tx(() => {
    run('DELETE FROM follow_requests WHERE follower_id=? AND followee_id=?', follower.id, target.id);
    if (run('INSERT OR IGNORE INTO follows(follower_id,followee_id,ip,created_at) VALUES(?,?,?,?)', follower.id, target.id, ip, now()).changes)
      addEvent(target.id, follower.id, 'follow', ip);
  });
}

route('PATCH', '/api/profile', { auth: 'user' }, ({ req, user, body }) => {
  updateProfile(user.id, body);
  if (typeof body.private === 'boolean') {
    run('UPDATE users SET is_private=? WHERE id=?', body.private ? 1 : 0, user.id);
    // Going public approves everyone who was waiting.
    if (!body.private) for (const r of all('SELECT follower_id FROM follow_requests WHERE followee_id=?', user.id)) addFollow({ id: r.follower_id }, user, clientIp(req));
  }
  return { ok: true };
});
route('PUT', '/api/profile/avatar', { auth: 'user', raw: true }, async ({ req, user }) => {
  rateLimit('upload', `avatar:${user.id}`, 3600_000);
  return { avatar: await saveAvatar(req, user.id) };
});

function visibleUser(name, viewer) {
  const u = userByName(name);
  const botOff = u?.is_bot && get("SELECT value FROM settings WHERE key='bot_enabled'")?.value === '0';
  if (!u || u.deleted_at || ((u.banned_at || botOff) && !isAdmin(viewer))) fail(404, 'User not found');
  return u;
}

const hasStory = (u, viewer) => canSeeOwner(u, viewer) && !!get("SELECT 1 FROM videos WHERE user_id=? AND kind='story' AND status='active' AND expires_at>?", u.id, now());

route('GET', '/api/users/:name', {}, ({ user, params }) => {
  const u = visibleUser(params.name, user);
  const blockedByMe = !!(user && get('SELECT 1 FROM blocks WHERE blocker_id=? AND blocked_id=?', user.id, u.id));
  if (!isAdmin(user) && user && !blockedByMe && blockedEither(user.id, u.id)) fail(404, 'User not found');
  const own = user?.id === u.id;
  if (!own) noteVisit(user, 'creator', u.id);
  const videos = own
    ? all("SELECT * FROM videos WHERE user_id=? AND status IN ('active','hidden') AND kind<>'story' ORDER BY id DESC", u.id).map((v) => videoCard(v, user))
    : listVideos(user, 'AND v.user_id=? ORDER BY v.id DESC', [u.id], 200);
  return {
    user: { ...publicUser(u), bio: u.bio, website: u.website, banned: !!u.banned_at, private: !!u.is_private },
    followers: followerCount(u.id),
    followingCount: get('SELECT COUNT(*) n FROM follows f JOIN users t ON t.id=f.followee_id AND t.banned_at IS NULL WHERE f.follower_id=?', u.id).n,
    posts: own ? videos.length : get("SELECT COUNT(*) n FROM videos WHERE user_id=? AND status='active' AND kind<>'story'", u.id).n,
    following: !!(user && follows(user.id, u.id)),
    requested: !!(user && get('SELECT 1 FROM follow_requests WHERE follower_id=? AND followee_id=?', user.id, u.id)),
    locked: !canSeeOwner(u, user), hasStory: hasStory(u, user),
    blocked: blockedByMe, isMe: own, videos,
  };
});

function peopleOf(name, viewer, sql) {
  const u = visibleUser(name, viewer);
  if (!canSeeOwner(u, viewer) || blockedEither(viewer?.id, u.id)) fail(403, 'This account is private');
  return { users: all(sql, u.id).filter((x) => !blockedEither(viewer?.id, x.id)).map((x) => ({ ...publicUser(x), following: !!(viewer && follows(viewer.id, x.id)) })) };
}
route('GET', '/api/users/:name/followers', {}, ({ user, params }) =>
  peopleOf(params.name, user, 'SELECT u.* FROM follows f JOIN users u ON u.id=f.follower_id AND u.banned_at IS NULL WHERE f.followee_id=? ORDER BY f.created_at DESC LIMIT 500'));
route('GET', '/api/users/:name/following', {}, ({ user, params }) =>
  peopleOf(params.name, user, 'SELECT u.* FROM follows f JOIN users u ON u.id=f.followee_id AND u.banned_at IS NULL WHERE f.follower_id=? ORDER BY f.created_at DESC LIMIT 500'));

route('POST', '/api/users/:name/follow', { auth: 'user' }, ({ req, user, params }) => {
  const target = visibleUser(params.name, user);
  if (target.id === user.id) fail(400, 'You cannot follow yourself');
  if (target.banned_at || blockedEither(user.id, target.id)) fail(403, 'You cannot follow this account');
  const ip = clientIp(req);
  const waiting = () => !!get('SELECT 1 FROM follow_requests WHERE follower_id=? AND followee_id=?', user.id, target.id);
  if (!follows(user.id, target.id) && !waiting()) {
    // The security bot sees the attempt first; a tripped rule means nothing is stored.
    if (checkEngagement(user, ip, 'follow', target.id)) fail(403, 'Account banned by the security bot');
    rateLimit('follow', user.id, 60_000);
    if (target.is_private) {
      run('INSERT INTO follow_requests(follower_id,followee_id,created_at) VALUES(?,?,?)', user.id, target.id, now());
      notify(target.id, 'follow_request', `@${user.username} asked to follow you`, { actorId: user.id, link: '#/requests' });
    } else {
      addFollow(user, target, ip);
      notify(target.id, 'follow', `@${user.username} followed you`, { actorId: user.id, link: `#/u/${user.username}` });
    }
  }
  return { following: follows(user.id, target.id), requested: waiting(), followers: followerCount(target.id) };
});

route('DELETE', '/api/users/:name/follow', { auth: 'user' }, ({ req, user, params }) => {
  const target = userByName(params.name);
  if (!target) fail(404, 'User not found');
  rateLimit('follow', user.id, 60_000);
  tx(() => {
    run('DELETE FROM follow_requests WHERE follower_id=? AND followee_id=?', user.id, target.id);
    if (run('DELETE FROM follows WHERE follower_id=? AND followee_id=?', user.id, target.id).changes)
      addEvent(target.id, user.id, 'unfollow', clientIp(req));
  });
  return { following: false, requested: false, followers: followerCount(target.id) };
});

route('GET', '/api/follow-requests', { auth: 'user' }, ({ user }) => ({
  users: all('SELECT u.* FROM follow_requests r JOIN users u ON u.id=r.follower_id AND u.banned_at IS NULL WHERE r.followee_id=? ORDER BY r.created_at DESC', user.id).map(publicUser),
}));
route('POST', '/api/follow-requests/:name', { auth: 'user' }, ({ req, user, params, body }) => {
  const from = userByName(params.name);
  if (!from || !get('SELECT 1 FROM follow_requests WHERE follower_id=? AND followee_id=?', from.id, user.id)) fail(404, 'No such request');
  if (body.accept) {
    addFollow(from, user, clientIp(req));
    notify(from.id, 'follow_accept', `@${user.username} accepted your follow request`, { actorId: user.id, link: `#/u/${user.username}` });
  } else run('DELETE FROM follow_requests WHERE follower_id=? AND followee_id=?', from.id, user.id);
  return { ok: true };
});

route('POST', '/api/users/:name/block', { auth: 'user' }, ({ req, user, params }) => {
  const target = userByName(params.name);
  if (!target || target.id === user.id) fail(400, 'You cannot block that account');
  tx(() => {
    run('INSERT OR IGNORE INTO blocks(blocker_id,blocked_id,created_at) VALUES(?,?,?)', user.id, target.id, now());
    run('DELETE FROM follow_requests WHERE (follower_id=? AND followee_id=?) OR (follower_id=? AND followee_id=?)', user.id, target.id, target.id, user.id);
    for (const [a, b] of [[user.id, target.id], [target.id, user.id]])
      if (run('DELETE FROM follows WHERE follower_id=? AND followee_id=?', a, b).changes) addEvent(b, a, 'unfollow', clientIp(req));
  });
  return { blocked: true };
});
route('DELETE', '/api/users/:name/block', { auth: 'user' }, ({ user, params }) => {
  const target = userByName(params.name);
  if (target) run('DELETE FROM blocks WHERE blocker_id=? AND blocked_id=?', user.id, target.id);
  return { blocked: false };
});
route('GET', '/api/blocks', { auth: 'user' }, ({ user }) => ({
  users: all('SELECT u.* FROM blocks b JOIN users u ON u.id=b.blocked_id WHERE b.blocker_id=?', user.id).map(publicUser),
}));

route('GET', '/api/search', {}, ({ user, query }) => {
  const q = text(query.get('q') || '', { name: 'Search', max: 60 }).replace(/^@/, '');
  if (!q) return { users: [], videos: [] };
  noteVisit(user, 'search', q);
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  const users = all(`SELECT * FROM users WHERE banned_at IS NULL AND deleted_at IS NULL AND (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')
    AND NOT (is_bot=1 AND EXISTS(SELECT 1 FROM settings WHERE key='bot_enabled' AND value='0')) LIMIT 30`, like, like)
    .filter((u) => !blockedEither(user?.id, u.id)).map(publicUser);
  return { users, videos: listVideos(user, "AND (v.caption LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\') ORDER BY v.id DESC", [like, like], 30) };
});
