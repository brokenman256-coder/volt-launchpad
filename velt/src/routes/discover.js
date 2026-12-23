// Home feed, stories, explore, hashtags, saved posts and suggestions.
import { route } from '../http.js';
import { get, all, run, now } from '../db.js';
import { fail, text, int, publicUser, userById } from '../util.js';
import { rateLimit } from '../security.js';
import { listVideos, videoFor, videoCard, canSeeVideo, blockedEither, followerCount, LISTABLE, lockOf, requireUnlocked } from '../social.js';
import { rank, profileOf, features, tagRules, suggestTags, noteVisit } from '../recommend.js';
import { audit } from '../notify.js';

const personalised = (user) => !!user?.personalize;
/** Ids the page already shows, so a re-ranked next page never repeats them. */
const seenParam = (query) => new Set(String(query.get('seen') || '').split(',').slice(0, 500).map(Number).filter(Boolean));

function candidates(user, where = '', params = []) {
  const me = user?.id ?? 0;
  return all(`SELECT v.* FROM videos v JOIN users u ON u.id=v.user_id WHERE ${LISTABLE} ${where} ORDER BY v.featured DESC, v.id DESC LIMIT 600`,
    me, me, user?.role === 'admin' ? 1 : 0, me, me, ...params);
}

function forYou(user, query, where, size) {
  const skip = seenParam(query);
  return rank(user, candidates(user, where)).filter((x) => !skip.has(x.v.id)).slice(0, size).map((x) => ({ ...videoCard(x.v, user), why: x.why }));
}

/** The vertical video feed: personalised when signed in, otherwise newest first. */
route('GET', '/api/feed', {}, ({ user, query }) => {
  if (personalised(user)) return { videos: forYou(user, query, "AND v.kind='video'", 8) };
  const offset = Math.max(0, int(query.get('offset') || 0, 'offset'));
  return { videos: listVideos(user, "AND v.kind='video' ORDER BY v.featured DESC, v.id DESC", [], 8, offset + seenParam(query).size) };
});

/** Home has two tabs: For you (ranked) and Following (newest from people you follow). */
route('GET', '/api/home', {}, ({ user, query }) => {
  const following = query.get('tab') === 'following';
  const mark = (p) => ({ ...p, suggested: !p.following && !p.mine });
  if (!following && personalised(user)) return { posts: forYou(user, query, '', 6).map(mark) };
  const offset = Math.max(0, int(query.get('offset') || 0, 'offset')) + seenParam(query).size;
  const me = user?.id ?? 0;
  const posts = following
    ? listVideos(user, 'AND (v.user_id=? OR EXISTS(SELECT 1 FROM follows f2 WHERE f2.follower_id=? AND f2.followee_id=v.user_id)) ORDER BY v.id DESC', [me, me], 6, offset)
    : listVideos(user, 'ORDER BY v.featured DESC, v.id DESC', [], 6, offset);
  return { posts: posts.map(mark) };
});

route('GET', '/api/explore', {}, ({ user }) => {
  if (personalised(user)) return { posts: rank(user, candidates(user, 'AND v.user_id<>?', [user.id])).slice(0, 60).map((x) => videoCard(x.v, user)) };
  return { posts: listVideos(user, `AND v.user_id<>? ORDER BY
    (SELECT COUNT(*) FROM reactions r JOIN users ru ON ru.id=r.user_id AND ru.banned_at IS NULL WHERE r.video_id=v.id AND r.kind='like') DESC, v.id DESC`, [user?.id ?? 0], 60) };
});

/** Hashtags used most this week, from posts this viewer can see. */
route('GET', '/api/trends', {}, ({ user }) => {
  const counts = new Map();
  for (const v of candidates(user, 'AND v.created_at>?', [now() - 7 * 86400_000])) for (const t of features(v).tags) counts.set(t, (counts.get(t) || 0) + 1);
  const rules = tagRules();
  for (const [tag, rule] of rules) if (rule === 'pinned' && !counts.has(tag)) counts.set(tag, 0);
  const pin = (t) => (rules.get(t) === 'pinned' ? 1 : 0);
  return { tags: [...counts].filter(([t]) => rules.get(t) !== 'blocked').sort((a, b) => pin(b[0]) - pin(a[0]) || b[1] - a[1]).slice(0, 10).map(([tag, posts]) => ({ tag, posts })) };
});

route('GET', '/api/tag-suggestions', { auth: 'user' }, ({ user, query }) => ({
  tags: suggestTags(String(query.get('text') || '').slice(0, 500), candidates(user)),
}));

route('GET', '/api/admin/tags', { auth: 'admin' }, () => {
  const counts = new Map();
  for (const v of all("SELECT caption, user_id, kind FROM videos WHERE status='active'")) for (const t of features(v).tags) counts.set(t, (counts.get(t) || 0) + 1);
  const rules = tagRules();
  for (const t of rules.keys()) if (!counts.has(t)) counts.set(t, 0);
  return { tags: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 300).map(([tag, posts]) => ({ tag, posts, rule: rules.get(tag) || null })) };
});
route('PUT', '/api/admin/tags/:tag', { auth: 'admin' }, ({ user, params, body }) => {
  const tag = params.tag.toLowerCase().replace(/^#/, '');
  if (!/^[\p{L}\p{N}_]{1,50}$/u.test(tag)) fail(400, 'A tag can use letters, numbers and underscore');
  if (body.rule === null) run('DELETE FROM tag_rules WHERE tag=?', tag);
  else if (['blocked', 'pinned'].includes(body.rule)) run('INSERT INTO tag_rules(tag,rule,created_at) VALUES(?,?,?) ON CONFLICT(tag) DO UPDATE SET rule=excluded.rule', tag, body.rule, now());
  else fail(400, 'Unknown rule');
  audit({ adminId: user.id, action: 'hashtag_rule', targetType: tag, newValue: body.rule || 'none' });
  return { ok: true };
});

/* ---------- what the ranking learns from, and the controls over it ---------- */
/** How much of a post was watched. It only shapes the sender's own feed: it never changes counts or money. */
route('POST', '/api/videos/:id/watch', { auth: 'user' }, ({ user, params, body }) => {
  const v = videoFor(int(params.id), user);
  if (!user.personalize || v.kind === 'story' || v.user_id === user.id || lockOf(v, user)) return { ok: true };
  const ratio = Number(body.ratio);
  const dwell = Math.round(Math.min(120_000, Math.max(0, Number(body.dwellMs) || 0)));
  if (!Number.isFinite(ratio) || ratio < 0) fail(400, 'ratio must be a number');
  rateLimit('watch', user.id, 60_000);
  run(`INSERT INTO watches(user_id,video_id,best_ratio,updated_at,dwell_ms) VALUES(?,?,?,?,?)
    ON CONFLICT(user_id,video_id) DO UPDATE SET best_ratio=MAX(best_ratio,excluded.best_ratio), times=times+1, updated_at=excluded.updated_at, dwell_ms=MAX(dwell_ms,excluded.dwell_ms)`,
    user.id, v.id, Math.min(1, ratio), now(), dwell);
  return { ok: true };
});

route('PUT', '/api/videos/:id/not-interested', { auth: 'user' }, ({ user, params }) => {
  const v = videoFor(int(params.id), user);
  run('INSERT OR IGNORE INTO hidden_posts(user_id,video_id,created_at) VALUES(?,?,?)', user.id, v.id, now());
  return { ok: true };
});

route('GET', '/api/interests', { auth: 'user' }, ({ user }) => {
  const p = profileOf(user);
  const top = (map, n) => [...map].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, n);
  const max = Math.max(1, ...p.tags.values(), ...p.words.values());
  return {
    personalize: !!user.personalize,
    topics: [...top(p.tags, 10).map(([name, n]) => ({ name: `#${name}`, strength: n / max })), ...top(p.words, 6).map(([name, n]) => ({ name, strength: n / max }))],
    creators: top(p.creator, 6).map(([id]) => userById(id)).filter((u) => u && !u.banned_at && !blockedEither(user.id, u.id)).map(publicUser),
    formats: top(p.format, 3).map(([name]) => ({ video: 'Videos', photo: 'Photos' })[name] || name),
  };
});
route('PATCH', '/api/interests', { auth: 'user' }, ({ user, body }) => {
  run('UPDATE users SET personalize=? WHERE id=?', body.personalize ? 1 : 0, user.id);
  return { personalize: !!body.personalize };
});
/** Forget what was learned. Likes and follows stay, but only activity from now on shapes the feed. */
route('DELETE', '/api/interests', { auth: 'user' }, ({ user }) => {
  run('DELETE FROM watches WHERE user_id=?', user.id);
  run('DELETE FROM hidden_posts WHERE user_id=?', user.id);
  run('DELETE FROM interest_visits WHERE user_id=?', user.id);
  run('UPDATE users SET interests_reset_at=? WHERE id=?', now(), user.id);
  return { ok: true };
});

route('PUT', '/api/videos/:id/vote', { auth: 'user' }, ({ user, params, body }) => {
  const v = videoFor(int(params.id), user);
  requireUnlocked(v, user);
  const poll = get('SELECT options FROM polls WHERE video_id=?', v.id);
  if (!poll || v.status !== 'active') fail(404, 'There is no poll here');
  const choice = int(body.choice, 'choice');
  if (choice < 0 || choice >= JSON.parse(poll.options).length) fail(400, 'Pick one of the choices');
  rateLimit('like', `vote:${user.id}`, 60_000);
  run('INSERT INTO poll_votes(video_id,user_id,choice,created_at) VALUES(?,?,?,?) ON CONFLICT(video_id,user_id) DO UPDATE SET choice=excluded.choice', v.id, user.id, choice, now());
  return { poll: videoCard(v, user).poll };
});

route('GET', '/api/tags/:tag', {}, ({ user, params }) => {
  if (tagRules().get(params.tag.toLowerCase()) === 'blocked') return { tag: params.tag.toLowerCase(), posts: [] };
  const tag = text(params.tag, { name: 'Tag', min: 1, max: 60 }).toLowerCase();
  if (!/^[\p{L}\p{N}_]+$/u.test(tag)) fail(400, 'That is not a hashtag');
  const exact = new RegExp(`#${tag}(?![\\p{L}\\p{N}_])`, 'iu');
  noteVisit(user, 'tag', tag);
  return { tag, posts: listVideos(user, "AND v.caption LIKE ? ESCAPE '\\' ORDER BY v.id DESC", [`%#${tag.replace(/_/g, '\\_')}%`], 200).filter((p) => exact.test(p.caption)) };
});

route('GET', '/api/suggestions', { auth: 'user' }, ({ user }) => {
  const rows = all(`SELECT * FROM users u WHERE u.id<>? AND u.banned_at IS NULL AND u.deleted_at IS NULL AND u.is_bot=0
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


/** Time spent in the app. Measured by the server's clock, so a page cannot claim more time than passed. */
route('POST', '/api/heartbeat', { auth: 'user' }, ({ user }) => {
  rateLimit('beat', user.id, 60_000);
  const day = new Date(now()).toISOString().slice(0, 10);
  const row = get('SELECT last_at FROM screen_time WHERE user_id=? ORDER BY day DESC LIMIT 1', user.id);
  const gap = row ? Math.round((now() - row.last_at) / 1000) : 0;
  run('INSERT INTO screen_time(user_id,day,seconds,last_at) VALUES(?,?,?,?) ON CONFLICT(user_id,day) DO UPDATE SET seconds=seconds+excluded.seconds, last_at=excluded.last_at',
    user.id, day, gap <= 60 ? gap : 0, now());
  return { ok: true };
});

route('GET', '/api/admin/insights', { auth: 'admin' }, () => {
  const since = new Date(now() - 6 * 86400_000).toISOString().slice(0, 10);
  return {
    days: all('SELECT day, COUNT(*) people, SUM(seconds) seconds FROM screen_time WHERE day>=? GROUP BY day ORDER BY day DESC', since),
    users: all('SELECT u.id, u.username, SUM(s.seconds) seconds, COUNT(*) days FROM screen_time s JOIN users u ON u.id=s.user_id AND u.deleted_at IS NULL WHERE s.day>=? GROUP BY u.id ORDER BY seconds DESC LIMIT 100', since),
    posts: all(`SELECT v.id, u.username, v.caption, COUNT(*) people, SUM(w.dwell_ms) ms, ROUND(AVG(w.best_ratio)*100) percent FROM watches w
      JOIN videos v ON v.id=w.video_id AND v.status='active' JOIN users u ON u.id=v.user_id GROUP BY v.id ORDER BY ms DESC, people DESC LIMIT 30`),
  };
});
