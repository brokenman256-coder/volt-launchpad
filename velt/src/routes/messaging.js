// Direct messages, notifications and the live event stream.
import { route } from '../http.js';
import { get, all, run, now } from '../db.js';
import { fail, text, int, userByName, userById, publicUser } from '../util.js';
import { clientIp } from '../auth.js';
import { rateLimit, record } from '../security.js';
import { notify } from '../notify.js';
import { push, subscribe } from '../events.js';
import { blockedEither, canSeeVideo, videoFor, lockOf } from '../social.js';

/** A shared post is shown only to someone who is allowed to see it. */
function shared(id, viewerId) {
  if (!id) return null;
  const v = get('SELECT * FROM videos WHERE id=?', id);
  if (!canSeeVideo(v, userById(viewerId))) return { unavailable: true };
  return { id: v.id, kind: v.kind, mime: v.mime, username: userById(v.user_id).username, locked: !!lockOf(v, userById(viewerId)) };
}
const msg = (m, me) => ({ id: m.id, body: m.removed_at ? null : m.body, removed: !!m.removed_at, mine: m.from_id === me, createdAt: m.created_at, post: m.removed_at ? null : shared(m.video_id, me) });

function send(fromId, toId, body, ip, videoId = null) {
  const id = Number(run('INSERT INTO messages(from_id,to_id,body,created_at,video_id) VALUES(?,?,?,?,?)', fromId, toId, body, now(), videoId).lastInsertRowid);
  record('chat', fromId, ip, toId);
  const m = get('SELECT * FROM messages WHERE id=?', id);
  const from = userById(fromId);
  push(toId, 'message', { with: from.username, message: msg(m, toId) });
  push(fromId, 'message', { with: userById(toId).username, message: msg(m, fromId) });
  notify(toId, 'message', `New message from @${from.username}`, { actorId: fromId, link: `#/chat/${from.username}` });
  return m;
}

function botReply(bot, userId, body) {
  if (get("SELECT value FROM settings WHERE key='bot_enabled'")?.value === '0') return;
  const lower = body.toLowerCase();
  const hit = all('SELECT * FROM bot_replies ORDER BY id').find((r) => lower.includes(r.keyword.toLowerCase()));
  if (hit) send(bot.id, userId, hit.response, 'bot');
}

route('GET', '/api/chats', { auth: 'user' }, ({ user }) => {
  const rows = all(`SELECT m.*, CASE WHEN m.from_id=? THEN m.to_id ELSE m.from_id END AS other FROM messages m
    WHERE m.id IN (SELECT MAX(id) FROM messages WHERE from_id=? OR to_id=? GROUP BY CASE WHEN from_id=? THEN to_id ELSE from_id END)
    ORDER BY m.id DESC`, user.id, user.id, user.id, user.id);
  return {
    chats: rows.map((m) => ({
      user: publicUser(userById(m.other)), last: msg(m, user.id),
      unread: get('SELECT COUNT(*) n FROM messages WHERE to_id=? AND from_id=? AND read_at IS NULL AND removed_at IS NULL', user.id, m.other).n,
    })),
  };
});

route('GET', '/api/chats/:name', { auth: 'user' }, ({ user, params }) => {
  const other = userByName(params.name);
  if (!other || other.id === user.id) fail(404, 'User not found');
  run('UPDATE messages SET read_at=? WHERE to_id=? AND from_id=? AND read_at IS NULL', now(), user.id, other.id);
  const rows = all('SELECT * FROM messages WHERE (from_id=? AND to_id=?) OR (from_id=? AND to_id=?) ORDER BY id DESC LIMIT 200', user.id, other.id, other.id, user.id);
  return { user: publicUser(other), messages: rows.reverse().map((m) => msg(m, user.id)) };
});

route('POST', '/api/chats/:name', { auth: 'user' }, ({ req, user, params, body }) => {
  const other = userByName(params.name);
  if (!other || other.id === user.id || other.banned_at) fail(404, 'User not found');
  if (blockedEither(user.id, other.id)) fail(403, 'You cannot message this account');
  rateLimit('chat', user.id, 60_000);
  const post = body.videoId ? videoFor(int(body.videoId, 'videoId'), user) : null;
  const content = text(body.body, { name: 'Message', min: post ? 0 : 1, max: 2000 });
  const m = send(user.id, other.id, content, clientIp(req), post?.id ?? null);
  if (other.is_bot) botReply(other, user.id, content);
  return { message: msg(m, user.id) };
});

route('GET', '/api/notifications', { auth: 'user' }, ({ user }) => ({
  notifications: all('SELECT id,type,text,link,created_at AS createdAt,read_at AS readAt FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 100', user.id),
}));
route('POST', '/api/notifications/read', { auth: 'user' }, ({ user }) => {
  run('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL', now(), user.id);
  return { ok: true };
});

route('GET', '/api/events', { auth: 'user', raw: true }, ({ res, user }) => subscribe(user.id, res));
