// "For You": ranks posts by what this person has shown they like. It reads only activity on this site,
// computes the profile fresh from stored rows (so un-liking something really removes it), and every
// person can see, reset or switch off their own profile under Your interests.
// It does not look inside a video: "the same kind of thing" means hashtags, caption words, creator and format.
import { get, all, run, now } from './db.js';
import { setting } from './settings.js';
import { pluginScore } from './plugins.js';

const HALF_LIFE = 14 * 86400_000;
const WINDOW = 90 * 86400_000;
const STOP = new Set('this that with from have what when your just will they them then than here there very into about over some more like love video photo post reel today'.split(' '));

export function features(v) {
  const caption = String(v.caption || '').toLowerCase();
  const tags = [...new Set([...caption.matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => m[1]))].slice(0, 15);
  const words = [...new Set(caption.replace(/[#@][\p{L}\p{N}_.]+/gu, ' ').match(/\p{L}{4,}/gu) || [])].filter((w) => !STOP.has(w)).slice(0, 15);
  return { tags, words, creator: v.user_id, format: v.kind };
}

/** Each thing the person did, as [videoId, weight, when]. Negative weights push similar posts down. */
function signals(userId, since) {
  const rows = [];
  const add = (sql, weight) => { for (const r of all(sql, userId, since)) rows.push([r.id, typeof weight === 'function' ? weight(r) : weight, r.t]); };
  add('SELECT video_id id, created_at t, kind FROM reactions WHERE user_id=? AND created_at>?', (r) => (r.kind === 'like' ? 3 : -4));
  add('SELECT video_id id, created_at t FROM comments WHERE user_id=? AND created_at>? AND deleted_at IS NULL', 2);
  add('SELECT video_id id, created_at t FROM saves WHERE user_id=? AND created_at>?', 4);
  add('SELECT video_id id, created_at t FROM messages WHERE from_id=? AND created_at>? AND video_id IS NOT NULL', 4);
  add('SELECT video_id id, created_at t FROM unlocks WHERE user_id=? AND created_at>?', 5);
  add('SELECT video_id id, updated_at t, best_ratio r, times, dwell_ms d FROM watches WHERE user_id=? AND updated_at>?',
    (r) => (r.r >= 0.9 ? 2 : r.r >= 0.5 ? 1 : r.r < 0.15 ? -1 : 0) + (r.times > 1 && r.r >= 0.5 ? 1 : 0) + (r.d >= 20_000 ? 1 : 0));
  add('SELECT video_id id, created_at t FROM hidden_posts WHERE user_id=? AND created_at>?', -4);
  return rows;
}

/** Recent things count for more: this sitting most of all, then the same time of day. */
function timing(t) {
  const session = now() - t < 30 * 60_000 ? 1 + 2 * (setting('feed_weight_now') / 100) : 1;
  const apart = Math.abs(new Date(t).getHours() - new Date(now()).getHours());
  return session * (Math.min(apart, 24 - apart) <= 2 ? 1.25 : 1) * 0.5 ** ((now() - t) / HALF_LIFE);
}

export function profileOf(user) {
  const since = Math.max(user.interests_reset_at || 0, now() - WINDOW);
  const scores = { tags: new Map(), words: new Map(), creator: new Map(), format: new Map() };
  const bump = (map, key, n) => map.set(key, (map.get(key) || 0) + n);
  const videos = new Map();
  for (const [id, weight, t] of signals(user.id, since)) {
    if (!weight) continue;
    if (!videos.has(id)) videos.set(id, get('SELECT user_id, caption, kind FROM videos WHERE id=?', id) || null);
    const v = videos.get(id);
    if (!v || v.user_id === user.id) continue;
    const w = weight * timing(t);
    const f = features(v);
    f.tags.forEach((x) => bump(scores.tags, x, w));
    f.words.forEach((x) => bump(scores.words, x, w));
    bump(scores.creator, f.creator, w);
    bump(scores.format, f.format, w);
  }
  // Profiles opened, hashtags browsed and words searched.
  for (const v of all('SELECT kind, key, created_at t FROM interest_visits WHERE user_id=? AND created_at>? ORDER BY created_at DESC LIMIT 500', user.id, since)) {
    const w = timing(v.t);
    if (v.kind === 'creator') bump(scores.creator, Number(v.key), 0.5 * w);
    else if (v.kind === 'tag') bump(scores.tags, v.key, 1.5 * w);
    else features({ caption: v.key, user_id: 0, kind: '' }).words.forEach((x) => { bump(scores.words, x, w); bump(scores.tags, x, w); });
  }
  for (const f of all('SELECT followee_id id FROM follows WHERE follower_id=?', user.id)) bump(scores.creator, f.id, 3);
  return scores;
}

// Scales a map to -1..1 so one very active signal type cannot drown the others.
const scaled = (map) => {
  const max = Math.max(1, ...[...map.values()].map(Math.abs));
  return (key) => (map.get(key) || 0) / max;
};

/** Returns rows in the order to show them, each with a short reason. */
export function rank(user, rows) {
  const p = profileOf(user);
  const [tag, word, creator, format] = [scaled(p.tags), scaled(p.words), scaled(p.creator), scaled(p.format)];
  // People who liked what you liked: their other likes are probably your kind of thing.
  const peers = new Map(all(`SELECT r2.video_id id, COUNT(DISTINCT r2.user_id) n FROM reactions r1
    JOIN reactions r2x ON r2x.video_id=r1.video_id AND r2x.kind='like' AND r2x.user_id<>r1.user_id
    JOIN users u ON u.id=r2x.user_id AND u.banned_at IS NULL
    JOIN reactions r2 ON r2.user_id=r2x.user_id AND r2.kind='like' AND r2.video_id<>r1.video_id
    WHERE r1.user_id=? AND r1.kind='like' AND r1.created_at>? GROUP BY r2.video_id`, user.id, user.interests_reset_at || 0).map((r) => [r.id, r.n]));
  const seen = new Set(all('SELECT video_id id FROM watches WHERE user_id=? UNION SELECT video_id FROM reactions WHERE user_id=?', user.id, user.id).map((r) => r.id));
  const hidden = new Set(all('SELECT video_id id FROM hidden_posts WHERE user_id=?', user.id).map((r) => r.id));
  const likes = new Map(all("SELECT r.video_id id, COUNT(*) n FROM reactions r JOIN users u ON u.id=r.user_id AND u.banned_at IS NULL WHERE r.kind='like' GROUP BY r.video_id").map((r) => [r.id, r.n]));

  const weight = (name) => setting(`feed_weight_${name}`) / 100;
  const [wTopic, wCreator, wPopular, wFresh] = ['topics', 'creator', 'popular', 'fresh'].map(weight);
  const blocked = new Set([...tagRules()].filter(([, rule]) => rule === 'blocked').map(([t]) => t));
  const scored = rows.filter((v) => !hidden.has(v.id) && !features(v).tags.some((t) => blocked.has(t))).map((v) => {
    const f = features(v);
    const topics = f.tags.map((t) => ({ n: 3 * wTopic * tag(t), why: `Because you like #${t}` }));
    const wordScore = f.words.reduce((n, w) => n + word(w), 0);
    const parts = [...topics,
      { n: 2 * wCreator * creator(f.creator), why: 'Because you enjoy this creator' },
      { n: Math.max(-2, Math.min(2, wordScore)), why: 'Similar to posts you liked' },
      { n: Math.min(2, peers.get(v.id) || 0), why: 'Liked by people with your taste' }];
    const extra = pluginScore(user.id, v);
    const interest = extra + parts.reduce((n, x) => n + x.n, 0) + (interestIsKnown(p) ? 0.5 * format(f.format) : 0);
    const best = parts.reduce((a, b) => (b.n > a.n ? b : a), { n: 0, why: '' });
    const fresh = 1 / (1 + (now() - v.created_at) / 86400_000);
    const score = interest + wPopular * 0.15 * Math.log1p(likes.get(v.id) || 0) + wFresh * 0.3 * fresh;
    // Lower tier sorts first: pinned by admin, matches your taste, everything else, disliked, already seen, your own.
    const tier = v.user_id === user.id ? 5 : seen.has(v.id) ? 4 : v.featured ? 0 : interest > 0.05 ? 1 : interest < -0.05 ? 3 : 2;
    return { v, score, tier, why: tier === 0 ? 'Featured' : tier === 1 ? best.why || 'Matches your interests' : tier === 2 ? 'Something new for you' : '' };
  });
  scored.sort((a, b) => a.tier - b.tier || b.score - a.score || b.v.id - a.v.id);
  return mixDiscovery(scored);
}

const interestIsKnown = (p) => p.creator.size + p.tags.size + p.words.size > 0;

/** Admin setting: how many of every 100 slots may go to posts outside the person's taste (0 = none while matches last). */
function mixDiscovery(list) {
  const percent = setting('foryou_discovery_percent');
  if (!percent) return list;
  const matched = list.filter((x) => x.tier <= 1), other = list.filter((x) => x.tier === 2), rest = list.filter((x) => x.tier > 2);
  const every = Math.max(1, Math.round(100 / percent));
  const out = [];
  while (matched.length || other.length) {
    const explore = other.length && (!matched.length || (out.length + 1) % every === 0);
    out.push(explore ? other.shift() : matched.shift());
  }
  return [...out, ...rest];
}

/** Remembers a browse or search for someone who has personalisation on. */
export function noteVisit(user, kind, key) {
  if (user?.personalize && key) run('INSERT INTO interest_visits(user_id,kind,key,created_at) VALUES(?,?,?,?)', user.id, kind, String(key).slice(0, 80).toLowerCase(), now());
}

/* ---------- hashtags ---------- */
export const tagRules = () => new Map(all('SELECT tag, rule FROM tag_rules').map((r) => [r.tag, r.rule]));

/** Suggests tags for a caption being typed: tags that usually go with these words, then the words themselves. */
export function suggestTags(caption, posts) {
  const rules = tagRules();
  const mine = features({ caption, user_id: 0, kind: '' });
  const score = new Map();
  const add = (tag, n) => { if (!mine.tags.includes(tag) && rules.get(tag) !== 'blocked') score.set(tag, (score.get(tag) || 0) + n); };
  for (const post of posts) {
    const f = features(post);
    const shared = f.words.filter((w) => mine.words.includes(w)).length + f.tags.filter((t) => mine.tags.includes(t)).length;
    f.tags.forEach((t) => add(t, shared * 5 + 0.2 + (mine.words.includes(t) ? 5 : 0)));
  }
  mine.words.forEach((w) => add(w, 1));
  for (const [tag, rule] of rules) if (rule === 'pinned') add(tag, 2);
  return [...score].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([tag]) => tag);
}
