// Home feed, stories, explore, hashtags, saved posts and suggestions.
import { route } from '../http.js';
import { get, all, run, now } from '../db.js';
import { fail, text, int, publicUser, userById } from '../util.js';
import { rateLimit } from '../security.js';
import { listVideos, videoFor, videoCard, canSeeVideo, blockedEither, followerCount } from '../social.js';

/** Posts from people you follow first, then suggestions. */
route('GET', '/api/home', {}, ({ user, query }) => {
  const offset = Math.max(0, int(query.get('offset') || 0, 'offset'));
  const me = user?.id ?? 0;
  const posts = listVideos(user, `ORDER BY v.featured DESC,
    (v.user_id=? OR EXISTS(SELECT 1 FROM follows f2 WHERE f2.follower_id=? AND f2.followee_id=v.user_id)) DESC, v.id DESC`, [me, me], 6, offset);
  return { posts: posts.map((p) => ({ ...p, suggested: !p.following && !p.mine })) };
});

route('GET', '/api/explore', {}, ({ user }) => ({
  posts: listVideos(user, `AND v.user_id<>? ORDER BY
    ((SELECT COUNT(*) FROM reactions r JOIN users ru ON ru.id=r.user_id AND ru.banned_at IS NULL WHERE r.video_id=v.id AND r.kind='like')
     + (SELECT COUNT(*) FROM comments c WHERE c.video_id=v.id AND c.deleted_at IS NULL)) DESC, v.id DESC`, [user?.id ?? 0], 60),
}));

route('GET', '/api/tags/:tag', {}, ({ user, params }) => {
  const tag = text(params.tag, { name: 'Tag', min: 1, max: 60 }).toLowerCase();
  if (!/^[\p{L}\p{N}_]+$/u.test(tag)) fail(400, 'That is not a hashtag');
  const exact = new RegExp(`#${tag}(?![\\p{L}\\p{N}_])`, 'iu');
  return { tag, posts: listVideos(user, "AND v.caption LIKE ? ESCAPE '\\' ORDER BY v.id DESC", [`%#${tag.replace(/_/g, '\\_')}%`], 200).filter((p) => exact.test(p.caption)) };
});

route('GET', '/api/suggestions', { auth: 'user' }, ({ user }) => {
  const rows = all(`SELECT * FROM users u WHERE u.id<>? AND u.banned_at IS NULL AND u.is_bot=0
    AND NOT EXISTS(SELECT 1 FROM follows f WHERE f.follower_id=? AND f.followee_id=u.id)
    AND NOT EXISTS(SELECT 1 FROM follow_requests r WHERE r.follower_id=? AND r.followee_id=u.id)
    ORDER BY (SELECT COUNT(*) FROM follows f WHERE f.followee_id=u.id) DESC, u.id DESC LIMIT 20`, user.id, user.id, user.id);
  return { users: rows.filter((u) => !blockedEither(user.id, u.id)).slice(0, 5).map((u) => ({ ...publicUser(u), followers: followerCount(u.id) })) };
});

/* ---------- saved posts (private to their owner) ---------- */
route('PUT', '/api/videos/:id/save', { auth: 'user' }, ({ user, params, body }) => {
  const v = videoFor(int(params.id), user);
  if (v.kind === 'story') fail(400, 'Stories cannot be saved');
  rateLimit('like', `save:${user.id}`, 60_000);
  if (body.saved) run('INSERT OR IGNORE INTO saves(user_id,video_id,created_at) VALUES(?,?,?)', user.id, v.id, now());
  else run('DELETE FROM saves WHERE user_id=? AND video_id=?', user.id, v.id);
  return { saved: !!body.saved };
});
route('GET', '/api/saved', { auth: 'user' }, ({ user }) => ({
  posts: all('SELECT v.* FROM saves s JOIN videos v ON v.id=s.video_id WHERE s.user_id=? ORDER BY s.created_at DESC LIMIT 200', user.id)
    .filter((v) => canSeeVideo(v, user) && v.status === 'active').map((v) => videoCard(v, user)),
}));

/* ---------- stories: 24 hours, from you and the people you follow ---------- */
const liveStories = (userId) => all("SELECT * FROM videos WHERE user_id=? AND kind='story' AND status='active' AND expires_at>? ORDER BY id", userId, now());
const storyOf = (v, viewer) => ({
  id: v.id, mime: v.mime, src: `/media/video/${v.id}`, caption: v.caption, ai: !!v.is_ai, createdAt: v.created_at,
  seen: !!get('SELECT 1 FROM story_views WHERE story_id=? AND user_id=?', v.id, viewer.id),
});
const trayItem = (owner, viewer) => {
  const stories = liveStories(owner.id).filter((v) => canSeeVideo(v, viewer)).map((v) => storyOf(v, viewer));
  return stories.length ? { user: publicUser(owner), stories, unseen: owner.id !== viewer.id && stories.some((s) => !s.seen), mine: owner.id === viewer.id } : null;
};

route('GET', '/api/stories', { auth: 'user' }, ({ user }) => {
  const ids = all(`SELECT DISTINCT v.user_id id FROM videos v WHERE v.kind='story' AND v.status='active' AND v.expires_at>?
    AND (v.user_id=? OR v.user_id IN (SELECT followee_id FROM follows WHERE follower_id=?))`, now(), user.id, user.id);
  const tray = ids.map((r) => trayItem(userById(r.id), user)).filter(Boolean);
  return { tray: tray.sort((a, b) => b.mine - a.mine || b.unseen - a.unseen) };
});

/** One person's stories, for opening from their profile. */
route('GET', '/api/stories/:name', { auth: 'user' }, ({ user, params }) => {
  const owner = get('SELECT * FROM users WHERE username=?', params.name);
  const item = owner && !owner.banned_at ? trayItem(owner, user) : null;
  return item || fail(404, 'No story to show');
});

const story = (params, user) => {
  const v = videoFor(int(params.id), user);
  return v.kind === 'story' ? v : fail(404, 'Story not found');
};
route('POST', '/api/stories/:id/seen', { auth: 'user' }, ({ user, params }) => {
  const v = story(params, user);
  if (v.user_id !== user.id) run('INSERT OR IGNORE INTO story_views(story_id,user_id,created_at) VALUES(?,?,?)', v.id, user.id, now());
  return { ok: true };
});
route('GET', '/api/stories/:id/viewers', { auth: 'user' }, ({ user, params }) => {
  const v = story(params, user);
  if (v.user_id !== user.id && user.role !== 'admin') fail(403, 'Only the owner can see who watched');
  return { users: all('SELECT u.* FROM story_views s JOIN users u ON u.id=s.user_id AND u.banned_at IS NULL WHERE s.story_id=? ORDER BY s.created_at DESC', v.id).map(publicUser) };
});

