import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { route, readToFile, sendFile } from '../http.js';
import { get, all, run, tx, now, day } from '../db.js';
import { VIDEO_DIR, AVATAR_DIR } from '../config.js';
import { fail, text, int, publicUser, userById } from '../util.js';
import { clientIp, readSession } from '../auth.js';
import { rateLimit, checkEngagement, record } from '../security.js';
import { setting } from '../settings.js';
import { notify } from '../notify.js';
import { isAdmin, videoFor, videoCard, videoCounts, listVideos, addEvent, blockedEither, canSeeVideo } from '../social.js';
import { inspectVideo } from '../media.js';
import { createUpload, refreshUpload, localFile } from '../cloudflare.js';
import { creditViewEarnings } from '../ledger.js';

route('POST', '/api/uploads', { auth: 'user' }, ({ user, body }) => {
  rateLimit('upload', user.id, 3600_000);
  const caption = text(body.caption, { name: 'Caption', max: 500 });
  const size = int(body.size, 'size');
  const max = setting('max_upload_mb') * 1024 * 1024;
  if (size <= 0 || size > max) fail(413, `Videos can be at most ${setting('max_upload_mb')} MB`);
  if (!/\.(mp4|webm|mov)$/i.test(String(body.filename || ''))) fail(415, 'Only mp4, webm and mov videos are accepted');
  for (const stale of all("SELECT id FROM videos WHERE status='uploading' AND created_at<?", now() - 3600_000))
    run("DELETE FROM videos WHERE id=? AND status='uploading'", stale.id);
  const id = run("INSERT INTO videos(user_id,caption,is_ai,status,created_at) VALUES(?,?,?,'uploading',?)",
    user.id, caption, body.isAi ? 1 : 0, now()).lastInsertRowid;
  return { id: Number(id) };
});

route('PUT', '/api/uploads/:id/file', { auth: 'user', raw: true }, async ({ req, user, params }) => {
  const id = int(params.id);
  const row = get("SELECT * FROM videos WHERE id=? AND user_id=? AND status='uploading'", id, user.id);
  if (!row) fail(404, 'Upload not found');
  const tmp = path.join(VIDEO_DIR, `${id}-${crypto.randomUUID()}.part`);
  const size = await readToFile(req, tmp, setting('max_upload_mb') * 1024 * 1024);
  const drop = (status, message) => {
    fs.rmSync(tmp, { force: true });
    run('DELETE FROM videos WHERE id=?', id);
    fail(status, message);
  };
  // A second upload for the same id may have finished while this one was streaming.
  if (!get("SELECT 1 FROM videos WHERE id=? AND status='uploading'", id)) {
    fs.rmSync(tmp, { force: true });
    fail(409, 'That upload is already finished');
  }
  const info = inspectVideo(tmp);
  if (!info) drop(415, 'That file is not a playable mp4, webm or mov video');
  const limit = setting('max_video_seconds');
  if (info.duration > limit + 1) drop(400, `Videos can be at most ${limit} seconds (this one is ${Math.round(info.duration)})`);
  const file = `${id}.${info.ext}`;
  fs.renameSync(tmp, path.join(VIDEO_DIR, file));
  run("UPDATE videos SET file=?, mime=?, size=?, duration=?, status='active' WHERE id=?", file, info.mime, size, info.duration, id);
  const cloudflare = await createUpload(get('SELECT * FROM videos WHERE id=?', id));
  return { id, cloudflare };
});

route('POST', '/api/videos/:id/cloudflare-complete', { auth: 'user' }, async ({ user, params }) => {
  const v = get('SELECT * FROM videos WHERE id=? AND user_id=?', int(params.id), user.id);
  if (!v) fail(404, 'Video not found');
  return { status: await refreshUpload(v.id) };
});

route('GET', '/api/feed', {}, ({ user, query }) => {
  const offset = Math.max(0, int(query.get('offset') || 0, 'offset'));
  return { videos: listVideos(user, 'ORDER BY v.featured DESC, v.id DESC', [], 8, offset) };
});

route('GET', '/api/videos/:id', {}, ({ user, params }) => ({ video: videoCard(videoFor(int(params.id), user), user) }));

route('DELETE', '/api/videos/:id', { auth: 'user' }, ({ user, params }) => {
  const v = get("SELECT * FROM videos WHERE id=? AND user_id=? AND status='active'", int(params.id), user.id);
  if (!v) fail(404, 'Video not found');
  run("UPDATE videos SET status='deleted' WHERE id=?", v.id);
  return { ok: true };
});

/** One like OR one dislike per user per video. Any count sent by the client is ignored. */
route('PUT', '/api/videos/:id/reaction', { auth: 'user' }, ({ req, user, params, body }) => {
  const v = videoFor(int(params.id), user);
  const kind = body.kind ?? null;
  if (kind !== null && kind !== 'like' && kind !== 'dislike') fail(400, "kind must be 'like', 'dislike' or null");
  if (v.status !== 'active') fail(403, 'This video is not public');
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
        run('INSERT INTO reactions(user_id,video_id,kind,ip,created_at) VALUES(?,?,?,?,?)', user.id, v.id, kind, ip, now());
        addEvent(v.user_id, user.id, kind, ip, v.id);
      }
    });
    if (kind === 'like') notify(v.user_id, 'like', `@${user.username} liked your video`, { actorId: user.id, link: `#/v/${v.id}` });
  }
  const c = videoCounts(v.id);
  return { myReaction: kind, likes: c.likes, dislikes: c.dislikes };
});

/** Counts once per signed-in user per video per day; only these views earn money. */
route('POST', '/api/videos/:id/view', { auth: 'user' }, ({ req, user, params }) => {
  const v = videoFor(int(params.id), user);
  if (v.status === 'active' && v.user_id !== user.id && !user.is_bot) {
    const ip = clientIp(req);
    const t = now();
    tx(() => {
      const r = run('INSERT OR IGNORE INTO views(user_id,video_id,day,rate_cents,ip,created_at) VALUES(?,?,?,?,?,?)',
        user.id, v.id, day(t), setting('earn_rate_cents_per_1000'), ip, t);
      if (!r.changes) return;
      addEvent(v.user_id, user.id, 'view', ip, v.id);
      creditViewEarnings(v.user_id, Number(r.lastInsertRowid));
    });
  }
  return { views: videoCounts(v.id).views };
});

const comment = (c, viewer) => ({
  id: c.id, body: c.body, createdAt: c.created_at, user: publicUser(userById(c.user_id)),
  canDelete: !!viewer && (viewer.id === c.user_id || isAdmin(viewer)),
});

route('GET', '/api/videos/:id/comments', {}, ({ user, params }) => {
  const v = videoFor(int(params.id), user);
  const rows = all(`SELECT c.* FROM comments c JOIN users u ON u.id=c.user_id AND u.banned_at IS NULL
    WHERE c.video_id=? AND c.deleted_at IS NULL ORDER BY c.id DESC LIMIT 200`, v.id);
  return { comments: rows.filter((c) => !blockedEither(user?.id, c.user_id)).map((c) => comment(c, user)) };
});

route('POST', '/api/videos/:id/comments', { auth: 'user' }, ({ req, user, params, body }) => {
  const v = videoFor(int(params.id), user);
  if (v.status !== 'active') fail(403, 'This video is not public');
  rateLimit('comment', user.id, 60_000);
  const message = text(body.body, { name: 'Comment', min: 1, max: 500 });
  const ip = clientIp(req);
  const id = tx(() => {
    const r = run('INSERT INTO comments(video_id,user_id,body,ip,created_at) VALUES(?,?,?,?,?)', v.id, user.id, message, ip, now());
    addEvent(v.user_id, user.id, 'comment', ip, v.id);
    record('comment', user.id, ip, v.id);
    return Number(r.lastInsertRowid);
  });
  notify(v.user_id, 'comment', `@${user.username} commented: ${message.slice(0, 80)}`, { actorId: user.id, link: `#/v/${v.id}` });
  return { comment: comment(get('SELECT * FROM comments WHERE id=?', id), user), comments: videoCounts(v.id).comments };
});

/** Owner of the comment or an admin (admins use the dashboard route, which also records an appealable removal). */
route('DELETE', '/api/comments/:id', { auth: 'user' }, ({ req, user, params }) => {
  const c = get('SELECT * FROM comments WHERE id=? AND deleted_at IS NULL', int(params.id));
  if (!c) fail(404, 'Comment not found');
  if (c.user_id !== user.id) fail(403, isAdmin(user) ? 'Delete other people’s comments from the admin dashboard' : 'You can only delete your own comments');
  tx(() => {
    run('UPDATE comments SET deleted_at=?, deleted_by=? WHERE id=?', now(), user.id, c.id);
    const v = get('SELECT user_id FROM videos WHERE id=?', c.video_id);
    addEvent(v.user_id, c.user_id, 'uncomment', clientIp(req), c.video_id);
  });
  return { ok: true };
});

route('GET', '/media/video/:id', {}, ({ req, res, params }) => {
  const viewer = readSession(req);
  const v = get('SELECT * FROM videos WHERE id=?', Number(params.id) || 0);
  if (!canSeeVideo(v, viewer && !viewer.appealOnly ? viewer.user : null)) fail(404, 'Video not found');
  // .mov is served as mp4: Chrome and Firefox will play H.264 QuickTime files that way.
  sendFile(req, res, localFile(v), v.mime === 'video/quicktime' ? 'video/mp4' : v.mime, { 'Cache-Control': 'private, max-age=60' });
});

route('GET', '/media/avatar/:name', {}, ({ req, res, params }) => {
  const m = /^[a-f0-9-]{36}\.(png|jpg|gif|webp)$/.exec(params.name);
  if (!m) fail(404, 'Not found');
  sendFile(req, res, path.join(AVATAR_DIR, params.name), m[1] === 'jpg' ? 'image/jpeg' : `image/${m[1]}`, { 'Cache-Control': 'public, max-age=31536000, immutable' });
});
