import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { route, readToFile, sendFile } from '../http.js';
import { get, all, run, tx, now, day } from '../db.js';
import { VIDEO_DIR, AVATAR_DIR } from '../config.js';
import { fail, text, int, publicUser, userById, userByName, dollarsToCents, fmtUsd } from '../util.js';
import { clientIp, readSession } from '../auth.js';
import { rateLimit, checkEngagement, record } from '../security.js';
import { setting } from '../settings.js';
import { notify } from '../notify.js';
import { isAdmin, videoFor, videoCard, videoCounts, listVideos, addEvent, blockedEither, canSeeVideo, deleteComment, notifyMentions, lockOf, requireUnlocked, MOODS } from '../social.js';
import { inspectVideo, sniffImage } from '../media.js';
import { createUpload, refreshUpload, localFile } from '../cloudflare.js';
import { creditViewEarnings, earningStatus, balances, entry } from '../ledger.js';

const PHOTO_MAX = 10 * 1024 * 1024;
const STORY_HOURS = 24;

route('POST', '/api/uploads', { auth: 'user' }, ({ user, body }) => {
  const kind = body.kind ?? 'video';
  if (!['video', 'photo', 'story'].includes(kind)) fail(400, 'Unknown upload type');
  rateLimit('upload', kind === 'story' ? `story:${user.id}` : user.id, 3600_000);
  const caption = text(body.caption, { name: 'Caption', max: kind === 'story' ? 200 : 500 });
  const size = int(body.size, 'size');
  const max = setting('max_upload_mb') * 1024 * 1024;
  if (size <= 0 || size > max) fail(413, `Files can be at most ${setting('max_upload_mb')} MB`);
  const allowed = { video: /\.(mp4|webm|mov)$/i, photo: /\.(png|jpe?g|gif|webp)$/i, story: /\.(mp4|webm|mov|png|jpe?g|gif|webp)$/i }[kind];
  if (!allowed.test(String(body.filename || ''))) fail(415, kind === 'video' ? 'Only mp4, webm and mov videos are accepted' : 'That file type is not accepted here');
  for (const stale of all("SELECT id FROM videos WHERE status='uploading' AND created_at<?", now() - 3600_000)) discard(stale.id);
  // Price and opening time are fixed when the post is made, so buyers cannot be re-charged later.
  const price = body.price ? dollarsToCents(body.price) : 0;
  const opensAt = body.opensAt ? int(body.opensAt, 'opensAt') : null;
  if (kind === 'story' && (price || opensAt)) fail(400, 'Stories cannot be locked');
  let poll = null;
  if (body.poll !== undefined && body.poll !== null) {
    if (kind === 'story' || !Array.isArray(body.poll) || body.poll.length < 2 || body.poll.length > 4) fail(400, 'A poll needs 2 to 4 choices');
    poll = body.poll.map((o) => text(o, { name: 'Poll choice', min: 1, max: 40 }));
  }
  if (price > 50_000) fail(400, 'A locked post can cost at most $500');
  if (opensAt && (opensAt <= now() || opensAt > now() + 366 * 86400_000)) fail(400, 'Pick an opening time within the next year');
  const id = run("INSERT INTO videos(user_id,caption,is_ai,kind,status,created_at,price_cents,opens_at) VALUES(?,?,?,?,'uploading',?,?,?)",
    user.id, caption, body.isAi ? 1 : 0, kind, now(), price, opensAt).lastInsertRowid;
  if (poll) run('INSERT INTO polls(video_id,options) VALUES(?,?)', id, JSON.stringify(poll));
  return { id: Number(id) };
});

/** Drops an upload that never finished, along with its files. */
function discard(id) {
  for (const m of all('SELECT file FROM post_media WHERE video_id=?', id)) fs.rmSync(path.join(VIDEO_DIR, m.file), { force: true });
  run('DELETE FROM post_media WHERE video_id=?', id);
  run("DELETE FROM videos WHERE id=? AND status='uploading'", id);
}

const pending = (params, user) => get("SELECT * FROM videos WHERE id=? AND user_id=? AND status='uploading'", int(params.id), user.id) || fail(404, 'Upload not found');

async function receive(req, row, maxBytes) {
  const tmp = path.join(VIDEO_DIR, `${row.id}-${crypto.randomUUID()}.part`);
  const size = await readToFile(req, tmp, maxBytes);
  // Another request for the same id may have finished while this one was streaming.
  if (!get("SELECT 1 FROM videos WHERE id=? AND status='uploading'", row.id)) {
    fs.rmSync(tmp, { force: true });
    fail(409, 'That upload is already finished');
  }
  return { tmp, size };
}
const imageType = (file) => {
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(32);
  const n = fs.readSync(fd, head, 0, 32, 0);
  fs.closeSync(fd);
  const ext = sniffImage(head.subarray(0, n));
  return ext && { ext, mime: ext === 'jpg' ? 'image/jpeg' : `image/${ext}` };
};

function published(video, user) {
  notifyMentions(video.caption, user, video);
}

/** The single file of a reel or story. */
route('PUT', '/api/uploads/:id/file', { auth: 'user', raw: true }, async ({ req, user, params }) => {
  const row = pending(params, user);
  if (row.kind === 'photo') fail(400, 'Send photos to the photo upload address');
  const { tmp, size } = await receive(req, row, setting('max_upload_mb') * 1024 * 1024);
  const drop = (status, message) => {
    fs.rmSync(tmp, { force: true });
    discard(row.id);
    fail(status, message);
  };
  const image = row.kind === 'story' ? imageType(tmp) : null;
  if (image && size > PHOTO_MAX) drop(413, 'Photos can be at most 10 MB');
  const info = image || inspectVideo(tmp);
  if (!info) drop(415, row.kind === 'story' ? 'That file is not a supported photo or video' : 'That file is not a playable mp4, webm or mov video');
  const limit = row.kind === 'story' ? 60 : setting('max_video_seconds');
  if (!image && info.duration > limit + 1) drop(400, `Videos can be at most ${limit} seconds (this one is ${Math.round(info.duration)})`);
  const file = `${row.id}.${info.ext}`;
  fs.renameSync(tmp, path.join(VIDEO_DIR, file));
  const t = now();
  run("UPDATE videos SET file=?, mime=?, size=?, duration=?, status='active', created_at=?, expires_at=? WHERE id=?",
    file, info.mime, size, info.duration ?? null, t, row.kind === 'story' ? t + STORY_HOURS * 3600_000 : null, row.id);
  const video = get('SELECT * FROM videos WHERE id=?', row.id);
  published(video, user);
  // Only reels go to Cloudflare; photos and stories stay on this computer.
  const cloudflare = row.kind === 'video' && !video.price_cents && !video.opens_at ? await createUpload(video) : null;
  return { id: row.id, cloudflare };
});

/** One slide of a photo post (up to 10). The post goes live on publish. */
route('PUT', '/api/uploads/:id/photo', { auth: 'user', raw: true }, async ({ req, user, params }) => {
  const row = pending(params, user);
  if (row.kind !== 'photo') fail(400, 'That upload is not a photo post');
  const { tmp, size } = await receive(req, row, PHOTO_MAX);
  const info = imageType(tmp);
  const count = get('SELECT COUNT(*) n FROM post_media WHERE video_id=?', row.id).n;
  if (!info || count >= 10) {
    fs.rmSync(tmp, { force: true });
    fail(info ? 400 : 415, info ? 'A post can hold 10 photos' : 'Photos must be PNG, JPG, GIF or WebP');
  }
  const file = `${row.id}-${count}.${info.ext}`;
  fs.renameSync(tmp, path.join(VIDEO_DIR, file));
  run('INSERT INTO post_media(video_id,position,file,mime,size) VALUES(?,?,?,?,?)', row.id, count, file, info.mime, size);
  return { count: count + 1 };
});

route('POST', '/api/uploads/:id/publish', { auth: 'user' }, ({ user, params }) => {
  const row = pending(params, user);
  const first = get('SELECT * FROM post_media WHERE video_id=? AND position=0', row.id);
  if (row.kind !== 'photo' || !first) fail(400, 'Add at least one photo first');
  const total = get('SELECT SUM(size) n FROM post_media WHERE video_id=?', row.id).n;
  run("UPDATE videos SET file=?, mime=?, size=?, status='active', created_at=? WHERE id=?", first.file, first.mime, total, now(), row.id);
  published(get('SELECT * FROM videos WHERE id=?', row.id), user);
  return { id: row.id };
});

route('POST', '/api/videos/:id/cloudflare-complete', { auth: 'user' }, async ({ user, params }) => {
  const v = get('SELECT * FROM videos WHERE id=? AND user_id=?', int(params.id), user.id);
  if (!v) fail(404, 'Video not found');
  return { status: await refreshUpload(v.id) };
});

route('GET', '/api/videos/:id', {}, ({ user, params }) => ({ video: videoCard(videoFor(int(params.id), user), user) }));

/** Buy a locked post: the money moves from the viewer to the creator in one step, or not at all. */
route('POST', '/api/videos/:id/unlock', { auth: 'user' }, ({ user, params }) => {
  const v = videoFor(int(params.id), user);
  rateLimit('like', `unlock:${user.id}`, 60_000);
  tx(() => {
    if (v.status !== 'active' || lockOf(v, user) !== 'price') fail(409, v.opens_at > now() ? 'This capsule has not opened yet' : 'There is nothing to unlock');
    if (balances(user.id).available < v.price_cents) fail(402, 'Not enough balance in your wallet');
    run('INSERT INTO unlocks(user_id,video_id,price_cents,created_at) VALUES(?,?,?,?)', user.id, v.id, v.price_cents, now());
    entry(user.id, -v.price_cents, 'unlock_paid', { refType: 'video', refId: v.id });
    entry(v.user_id, v.price_cents, 'unlock_earned', { refType: 'video', refId: v.id });
  });
  notify(v.user_id, 'unlock', `@${user.username} unlocked your post for ${fmtUsd(v.price_cents)}`, { actorId: user.id, link: `#/v/${v.id}` });
  return { video: videoCard(v, user), ...balances(user.id) };
});

route('PATCH', '/api/videos/:id', { auth: 'user' }, ({ user, params, body }) => {
  const v = get("SELECT * FROM videos WHERE id=? AND user_id=? AND status='active' AND kind<>'story'", int(params.id), user.id) || fail(404, 'Post not found');
  const caption = text(body.caption, { name: 'Caption', max: 500 });
  run('UPDATE videos SET caption=? WHERE id=?', caption, v.id);
  notifyMentions(caption, user, { ...v, caption }, v.caption.match(/@[\w.]+/g)?.map((m) => userByName(m.slice(1))?.id) || []);
  return { caption };
});

route('DELETE', '/api/videos/:id', { auth: 'user' }, ({ user, params }) => {
  const v = get("SELECT * FROM videos WHERE id=? AND user_id=? AND status='active'", int(params.id), user.id);
  if (!v) fail(404, 'Post not found');
  run("UPDATE videos SET status='deleted', featured=0 WHERE id=?", v.id);
  return { ok: true };
});

/** One like OR one dislike per user per video. Any count sent by the client is ignored. */
route('PUT', '/api/videos/:id/reaction', { auth: 'user' }, ({ req, user, params, body }) => {
  const v = videoFor(int(params.id), user);
  const kind = body.kind ?? null;
  if (kind !== null && kind !== 'like' && kind !== 'dislike') fail(400, "kind must be 'like', 'dislike' or null");
  if (v.status !== 'active' || v.kind === 'story') fail(403, 'You cannot react to this');
  requireUnlocked(v, user);
  const mood = kind === 'like' && MOODS.includes(body.mood) ? body.mood : null;
  const current = get('SELECT kind FROM reactions WHERE user_id=? AND video_id=?', user.id, v.id)?.kind ?? null;
  if (current !== kind) {
    const ip = clientIp(req);
    if (kind && checkEngagement(user, ip, kind, v.user_id)) fail(403, 'Account banned by the security bot');
    rateLimit(kind || current, user.id, 60_000);
    tx(() => {
      if (current) {
        run('DELETE FROM reactions WHERE user_id=? AND video_id=?', user.id, v.id);
        addEvent(v.user_id, user.id, `un${current}`, ip, v.id);
      }
      if (kind) {
        run('INSERT INTO reactions(user_id,video_id,kind,ip,created_at,mood) VALUES(?,?,?,?,?,?)', user.id, v.id, kind, ip, now(), mood);
        addEvent(v.user_id, user.id, kind, ip, v.id);
      }
    });
    if (kind === 'like') notify(v.user_id, 'like', `@${user.username} liked your video`, { actorId: user.id, link: `#/v/${v.id}` });
  }
  // Changing only the mood is not a new like: no event, no notification.
  else if (mood) {
    rateLimit('like', user.id, 60_000);
    run('UPDATE reactions SET mood=? WHERE user_id=? AND video_id=?', mood, user.id, v.id);
  }
  const card = videoCard(v, user);
  return { myReaction: kind, myMood: card.myMood, moods: card.moods, likes: card.likes, dislikes: card.dislikes };
});

/** Counts once per signed-in user per video per day; only these views earn money. */
route('POST', '/api/videos/:id/view', { auth: 'user' }, ({ req, user, params }) => {
  const v = videoFor(int(params.id), user);
  if (v.kind === 'video' && v.status === 'active' && v.user_id !== user.id && !user.is_bot && !lockOf(v, user)) {
    const ip = clientIp(req);
    const t = now();
    tx(() => {
      const r = run('INSERT OR IGNORE INTO views(user_id,video_id,day,rate_cents,ip,created_at) VALUES(?,?,?,?,?,?)',
        user.id, v.id, day(t), earningStatus(v.user_id).rate, ip, t);
      if (!r.changes) return;
      addEvent(v.user_id, user.id, 'view', ip, v.id);
      creditViewEarnings(v.user_id, Number(r.lastInsertRowid));
    });
  }
  return { views: videoCounts(v.id).views };
});

const commentLikes = (id) => get('SELECT COUNT(*) n FROM comment_likes l JOIN users u ON u.id=l.user_id AND u.banned_at IS NULL WHERE l.comment_id=?', id).n;
const comment = (c, viewer) => ({
  id: c.id, parentId: c.parent_id, atMs: c.at_ms, body: c.body, createdAt: c.created_at, user: publicUser(userById(c.user_id)),
  likes: commentLikes(c.id), liked: !!(viewer && get('SELECT 1 FROM comment_likes WHERE user_id=? AND comment_id=?', viewer.id, c.id)),
  canDelete: !!viewer && (viewer.id === c.user_id || isAdmin(viewer)),
});

route('GET', '/api/videos/:id/comments', {}, ({ user, params }) => {
  const v = videoFor(int(params.id), user);
  requireUnlocked(v, user);
  const rows = all(`SELECT c.* FROM comments c JOIN users u ON u.id=c.user_id AND u.banned_at IS NULL
    WHERE c.video_id=? AND c.deleted_at IS NULL ORDER BY c.id LIMIT 500`, v.id);
  return { comments: rows.filter((c) => !blockedEither(user?.id, c.user_id)).map((c) => comment(c, user)) };
});

route('POST', '/api/videos/:id/comments', { auth: 'user' }, ({ req, user, params, body }) => {
  const v = videoFor(int(params.id), user);
  if (v.status !== 'active' || v.kind === 'story') fail(403, 'Comments are off for this');
  requireUnlocked(v, user);
  rateLimit('comment', user.id, 60_000);
  let atMs = null;
  if (body.atMs !== undefined && body.atMs !== null) {
    atMs = int(body.atMs, 'atMs');
    if (v.kind !== 'video' || atMs < 0 || atMs > v.duration * 1000) fail(400, 'That moment is not in the video');
  }
  const message = text(body.body, { name: 'Comment', min: 1, max: 500 });
  // Replies are one level deep: replying to a reply joins the same thread.
  let parent = null;
  if (body.parentId) {
    parent = get('SELECT * FROM comments WHERE id=? AND video_id=? AND deleted_at IS NULL', int(body.parentId, 'parentId'), v.id) || fail(404, 'That comment is gone');
    if (blockedEither(user.id, parent.user_id)) fail(403, 'You cannot reply to this account');
  }
  const ip = clientIp(req);
  const id = tx(() => {
    const r = run('INSERT INTO comments(video_id,user_id,body,ip,created_at,parent_id,at_ms) VALUES(?,?,?,?,?,?,?)', v.id, user.id, message, ip, now(), parent ? parent.parent_id || parent.id : null, atMs);
    addEvent(v.user_id, user.id, 'comment', ip, v.id);
    record('comment', user.id, ip, v.id);
    return Number(r.lastInsertRowid);
  });
  notify(v.user_id, 'comment', `@${user.username} commented: ${message.slice(0, 80)}`, { actorId: user.id, link: `#/v/${v.id}` });
  if (parent && parent.user_id !== v.user_id) notify(parent.user_id, 'reply', `@${user.username} replied: ${message.slice(0, 80)}`, { actorId: user.id, link: `#/v/${v.id}` });
  notifyMentions(message, user, v, [v.user_id, parent?.user_id]);
  return { comment: comment(get('SELECT * FROM comments WHERE id=?', id), user), comments: videoCounts(v.id).comments };
});

/** Comment likes go through the security bot like any other like. */
route('PUT', '/api/comments/:id/like', { auth: 'user' }, ({ req, user, params, body }) => {
  const c = get('SELECT * FROM comments WHERE id=? AND deleted_at IS NULL', int(params.id)) || fail(404, 'Comment not found');
  requireUnlocked(videoFor(c.video_id, user), user);
  const on = !!body.liked;
  const has = !!get('SELECT 1 FROM comment_likes WHERE user_id=? AND comment_id=?', user.id, c.id);
  if (on !== has) {
    const ip = clientIp(req);
    if (on && checkEngagement(user, ip, 'like', c.user_id)) fail(403, 'Account banned by the security bot');
    rateLimit('like', user.id, 60_000);
    if (on) run('INSERT INTO comment_likes(user_id,comment_id,ip,created_at) VALUES(?,?,?,?)', user.id, c.id, ip, now());
    else run('DELETE FROM comment_likes WHERE user_id=? AND comment_id=?', user.id, c.id);
  }
  return { liked: on, likes: commentLikes(c.id) };
});

/** Owner of the comment or an admin (admins use the dashboard route, which also records an appealable removal). */
route('DELETE', '/api/comments/:id', { auth: 'user' }, ({ req, user, params }) => {
  const c = get('SELECT * FROM comments WHERE id=? AND deleted_at IS NULL', int(params.id));
  if (!c) fail(404, 'Comment not found');
  if (c.user_id !== user.id) fail(403, isAdmin(user) ? 'Delete other people’s comments from the admin dashboard' : 'You can only delete your own comments');
  tx(() => deleteComment(c, user.id, clientIp(req)));
  return { ok: true };
});

route('GET', '/media/video/:id', {}, ({ req, res, params, query }) => {
  const viewer = readSession(req);
  const v = get('SELECT * FROM videos WHERE id=?', Number(params.id) || 0);
  if (!canSeeVideo(v, viewer && !viewer.appealOnly ? viewer.user : null)) fail(404, 'Video not found');
  if (lockOf(v, viewer && !viewer.appealOnly ? viewer.user : null)) fail(403, 'This post is locked');
  let item = v;
  if (v.kind === 'photo') item = get('SELECT * FROM post_media WHERE video_id=? AND position=?', v.id, Number(query.get('n')) || 0) || fail(404, 'Not found');
  // .mov is served as mp4: Chrome and Firefox will play H.264 QuickTime files that way.
  sendFile(req, res, localFile(item), item.mime === 'video/quicktime' ? 'video/mp4' : item.mime, { 'Cache-Control': 'private, max-age=60' });
});

route('GET', '/media/avatar/:name', {}, ({ req, res, params }) => {
  const m = /^[a-f0-9-]{36}\.(png|jpg|gif|webp)$/.exec(params.name);
  if (!m) fail(404, 'Not found');
  sendFile(req, res, path.join(AVATAR_DIR, params.name), m[1] === 'jpg' ? 'image/jpeg' : `image/${m[1]}`, { 'Cache-Control': 'public, max-age=31536000, immutable' });
});
