// Shared read models: visibility, counts and video cards.
import { get, all, run, now } from './db.js';
import { publicUser, userById, userByName, fail } from './util.js';
import { notify } from './notify.js';
import { playbackUrl } from './cloudflare.js';

export const isAdmin = (u) => u?.role === 'admin';

export const blockedEither = (a, b) =>
  !!(a && b && get('SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)', a, b, b, a));

const adjustment = (type, id, metric) =>
  get('SELECT COALESCE(SUM(delta),0) n FROM count_adjustments WHERE target_type=? AND target_id=? AND metric=?', type, id, metric).n;

/** Public counts = real rows from accounts in good standing, plus logged admin adjustments. */
export function videoCounts(videoId) {
  const r = get(`SELECT COALESCE(SUM(kind='like'),0) likes, COALESCE(SUM(kind='dislike'),0) dislikes
    FROM reactions r JOIN users u ON u.id=r.user_id AND u.banned_at IS NULL WHERE r.video_id=?`, videoId);
  return {
    likes: Math.max(0, r.likes + adjustment('video', videoId, 'likes')),
    dislikes: Math.max(0, r.dislikes + adjustment('video', videoId, 'dislikes')),
    // Admin corrections are their own rows; counted views and money are never edited.
    views: Math.max(0, get('SELECT COUNT(*) n FROM views WHERE video_id=?', videoId).n + get('SELECT COALESCE(SUM(delta),0) n FROM view_adjustments WHERE video_id=?', videoId).n),
    comments: get('SELECT COUNT(*) n FROM comments c JOIN users u ON u.id=c.user_id AND u.banned_at IS NULL WHERE c.video_id=? AND c.deleted_at IS NULL', videoId).n,
  };
}

export const followerCount = (userId) => Math.max(0,
  get('SELECT COUNT(*) n FROM follows f JOIN users u ON u.id=f.follower_id AND u.banned_at IS NULL WHERE f.followee_id=?', userId).n +
  adjustment('user', userId, 'followers'));

export const follows = (a, b) => !!get('SELECT 1 FROM follows WHERE follower_id=? AND followee_id=?', a, b);

/** Private accounts show their posts to approved followers only. */
export const canSeeOwner = (owner, viewer) =>
  isAdmin(viewer) || viewer?.id === owner.id || !owner.is_private || !!(viewer && follows(viewer.id, owner.id));

export function canSeeVideo(v, viewer) {
  if (!v || v.status === 'uploading') return false;
  if (isAdmin(viewer)) return true;
  if (v.status === 'deleted') return false;
  if (viewer && viewer.id === v.user_id) return true;
  const owner = userById(v.user_id);
  if (v.kind === 'story' && v.expires_at < now()) return false;
  return v.status === 'active' && !owner.banned_at && !blockedEither(viewer?.id, v.user_id) && canSeeOwner(owner, viewer);
}

export const MOODS = ['fire', 'lol', 'wow', 'aww'];

/** Why this viewer cannot open the content yet: 'capsule' (not time), 'price' (not paid) or null. */
export function lockOf(v, viewer) {
  if (isAdmin(viewer) || viewer?.id === v.user_id) return null;
  if (v.opens_at > now()) return 'capsule';
  if (v.price_cents > 0 && !(viewer && get('SELECT 1 FROM unlocks WHERE user_id=? AND video_id=?', viewer.id, v.id))) return 'price';
  return null;
}
export const requireUnlocked = (v, viewer) => { if (lockOf(v, viewer)) fail(403, 'This post is locked'); };

/** Poll results stay hidden until you vote (the author always sees them). */
function pollOf(v, viewer) {
  const poll = get('SELECT options FROM polls WHERE video_id=?', v.id);
  if (!poll || lockOf(v, viewer)) return null;
  const mine = viewer ? get('SELECT choice FROM poll_votes WHERE video_id=? AND user_id=?', v.id, viewer.id)?.choice ?? null : null;
  const show = mine !== null || viewer?.id === v.user_id;
  const counts = new Map(all('SELECT p.choice, COUNT(*) n FROM poll_votes p JOIN users u ON u.id=p.user_id AND u.banned_at IS NULL WHERE p.video_id=? GROUP BY p.choice', v.id).map((r) => [r.choice, r.n]));
  return { mine, options: JSON.parse(poll.options).map((text, i) => ({ text, votes: show ? counts.get(i) || 0 : null })) };
}

export function videoFor(id, viewer) {
  const v = get('SELECT * FROM videos WHERE id=?', id);
  if (!canSeeVideo(v, viewer)) fail(404, 'Video not found');
  return v;
}

export function videoCard(v, viewer) {
  const owner = userById(v.user_id);
  const local = `/media/video/${v.id}`;
  const remote = playbackUrl(v);
  const lock = lockOf(v, viewer);
  const parts = v.kind === 'photo' && !lock ? all('SELECT position FROM post_media WHERE video_id=? ORDER BY position', v.id) : [];
  return {
    id: v.id, kind: v.kind, mime: v.mime, caption: v.caption, ai: !!v.is_ai, createdAt: v.created_at, status: v.status, featured: !!v.featured,
    src: lock ? null : remote || local, fallbackSrc: lock ? null : local,
    lock, price: v.price_cents, opensAt: v.opens_at, poll: pollOf(v, viewer),
    moods: Object.fromEntries(all(`SELECT r.mood, COUNT(*) n FROM reactions r JOIN users u ON u.id=r.user_id AND u.banned_at IS NULL
      WHERE r.video_id=? AND r.mood IS NOT NULL GROUP BY r.mood`, v.id).map((m) => [m.mood, m.n])), images: parts.map((p) => `${local}?n=${p.position}`), ...videoCounts(v.id),
    creator: publicUser(owner),
    myReaction: viewer ? get('SELECT kind FROM reactions WHERE user_id=? AND video_id=?', viewer.id, v.id)?.kind ?? null : null,
    following: viewer ? follows(viewer.id, v.user_id) : false,
    myMood: viewer ? get('SELECT mood FROM reactions WHERE user_id=? AND video_id=?', viewer.id, v.id)?.mood ?? null : null,
    saved: viewer ? !!get('SELECT 1 FROM saves WHERE user_id=? AND video_id=?', viewer.id, v.id) : false,
    mine: viewer?.id === v.user_id,
  };
}

/** SQL fragment: posts this viewer may browse (no stories, blocks or other people's private accounts). */
export const LISTABLE = `v.status='active' AND v.kind<>'story' AND u.banned_at IS NULL
  AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.blocker_id=? AND b.blocked_id=v.user_id) OR (b.blocker_id=v.user_id AND b.blocked_id=?))
  AND (?=1 OR u.is_private=0 OR u.id=? OR EXISTS(SELECT 1 FROM follows f WHERE f.follower_id=? AND f.followee_id=u.id))`;
export const listVideos = (viewer, where, params, limit, offset = 0) => {
  const me = viewer?.id ?? 0;
  return all(`SELECT v.* FROM videos v JOIN users u ON u.id=v.user_id WHERE ${LISTABLE} ${where} LIMIT ? OFFSET ?`,
    me, me, isAdmin(viewer) ? 1 : 0, me, me, ...params, limit, offset).map((v) => videoCard(v, viewer));
};

/** Deleting a comment takes its replies with it; they share a timestamp so a restore brings them back. */
export function deleteComment(c, byId, ip) {
  const t = now();
  const owner = get('SELECT user_id FROM videos WHERE id=?', c.video_id).user_id;
  for (const row of [c, ...all('SELECT * FROM comments WHERE parent_id=? AND deleted_at IS NULL', c.id)]) {
    run('UPDATE comments SET deleted_at=?, deleted_by=? WHERE id=?', t, byId, row.id);
    addEvent(owner, row.user_id, 'uncomment', ip, c.video_id);
  }
}
export function restoreComment(id) {
  const c = get('SELECT * FROM comments WHERE id=?', id);
  const owner = get('SELECT user_id FROM videos WHERE id=?', c.video_id).user_id;
  for (const row of [c, ...all('SELECT * FROM comments WHERE parent_id=? AND deleted_at=?', id, c.deleted_at)]) {
    run('UPDATE comments SET deleted_at=NULL, deleted_by=NULL WHERE id=?', row.id);
    addEvent(owner, row.user_id, 'comment', 'admin', c.video_id);
  }
}

/** Notify people @mentioned in a caption or comment, only if they may see the post. */
export function notifyMentions(body, actor, video, skip = []) {
  const names = [...new Set([...body.matchAll(/(?:^|[^\w@.])@([a-zA-Z0-9_.]{3,24})/g)].map((m) => m[1].replace(/\.+$/, '').toLowerCase()))].slice(0, 10);
  for (const name of names) {
    const u = userByName(name);
    if (!u || u.banned_at || skip.includes(u.id) || blockedEither(actor.id, u.id) || !canSeeVideo(video, u)) continue;
    notify(u.id, 'mention', `@${actor.username} mentioned you`, { actorId: actor.id, link: `#/v/${video.id}` });
  }
}

export const addEvent = (creatorId, actorId, type, ip, videoId = null) =>
  run('INSERT INTO events(creator_id,actor_id,video_id,type,ip,created_at) VALUES(?,?,?,?,?,?)', creatorId, actorId, videoId, type, ip, now());
