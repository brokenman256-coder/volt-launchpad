// Shared read models: visibility, counts and video cards.
import { get, all, run, now } from './db.js';
import { publicUser, userById, fail } from './util.js';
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
    views: get('SELECT COUNT(*) n FROM views WHERE video_id=?', videoId).n,
    comments: get('SELECT COUNT(*) n FROM comments c JOIN users u ON u.id=c.user_id AND u.banned_at IS NULL WHERE c.video_id=? AND c.deleted_at IS NULL', videoId).n,
  };
}

export const followerCount = (userId) => Math.max(0,
  get('SELECT COUNT(*) n FROM follows f JOIN users u ON u.id=f.follower_id AND u.banned_at IS NULL WHERE f.followee_id=?', userId).n +
  adjustment('user', userId, 'followers'));

export function canSeeVideo(v, viewer) {
  if (!v || v.status === 'uploading') return false;
  if (isAdmin(viewer)) return true;
  if (v.status === 'deleted') return false;
  if (viewer && viewer.id === v.user_id) return true;
  const owner = userById(v.user_id);
  return v.status === 'active' && !owner.banned_at && !blockedEither(viewer?.id, v.user_id);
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
  return {
    id: v.id, caption: v.caption, ai: !!v.is_ai, createdAt: v.created_at, status: v.status, featured: !!v.featured,
    src: remote || local, fallbackSrc: local, ...videoCounts(v.id),
    creator: publicUser(owner),
    myReaction: viewer ? get('SELECT kind FROM reactions WHERE user_id=? AND video_id=?', viewer.id, v.id)?.kind ?? null : null,
    following: viewer ? !!get('SELECT 1 FROM follows WHERE follower_id=? AND followee_id=?', viewer.id, v.user_id) : false,
    mine: viewer?.id === v.user_id,
  };
}

/** SQL fragment: videos anyone may browse, minus blocks with the viewer. */
export const LISTABLE = `v.status='active' AND u.banned_at IS NULL AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.blocker_id=? AND b.blocked_id=v.user_id) OR (b.blocker_id=v.user_id AND b.blocked_id=?))`;
export const listVideos = (viewer, where, params, limit, offset = 0) =>
  all(`SELECT v.* FROM videos v JOIN users u ON u.id=v.user_id WHERE ${LISTABLE} ${where} LIMIT ? OFFSET ?`,
    viewer?.id ?? 0, viewer?.id ?? 0, ...params, limit, offset).map((v) => videoCard(v, viewer));

export const addEvent = (creatorId, actorId, type, ip, videoId = null) =>
  run('INSERT INTO events(creator_id,actor_id,video_id,type,ip,created_at) VALUES(?,?,?,?,?,?)', creatorId, actorId, videoId, type, ip, now());
