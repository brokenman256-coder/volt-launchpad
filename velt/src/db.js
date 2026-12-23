import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA } from './config.js';

export const db = new DatabaseSync(path.join(DATA, 'app.db'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, display_name TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '', avatar TEXT, website TEXT NOT NULL DEFAULT '', pass_hash TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin')), is_bot INTEGER NOT NULL DEFAULT 0,
  banned_at INTEGER, created_at INTEGER NOT NULL, signup_ip TEXT);
CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), appeal_only INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, ip TEXT);
CREATE TABLE IF NOT EXISTS videos(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), caption TEXT NOT NULL DEFAULT '',
  is_ai INTEGER NOT NULL DEFAULT 0, file TEXT, mime TEXT, size INTEGER NOT NULL DEFAULT 0, duration REAL,
  status TEXT NOT NULL DEFAULT 'uploading' CHECK(status IN ('uploading','active','hidden','deleted')),
  featured INTEGER NOT NULL DEFAULT 0, cf_kind TEXT, cf_ref TEXT, cf_status TEXT, cf_url TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS videos_user ON videos(user_id);
CREATE TABLE IF NOT EXISTS reactions(
  user_id INTEGER NOT NULL REFERENCES users(id), video_id INTEGER NOT NULL REFERENCES videos(id),
  kind TEXT NOT NULL CHECK(kind IN ('like','dislike')), ip TEXT, created_at INTEGER NOT NULL, PRIMARY KEY(user_id, video_id));
CREATE INDEX IF NOT EXISTS reactions_video ON reactions(video_id);
CREATE TABLE IF NOT EXISTS follows(
  follower_id INTEGER NOT NULL REFERENCES users(id), followee_id INTEGER NOT NULL REFERENCES users(id),
  ip TEXT, created_at INTEGER NOT NULL, PRIMARY KEY(follower_id, followee_id));
CREATE INDEX IF NOT EXISTS follows_followee ON follows(followee_id);
CREATE TABLE IF NOT EXISTS blocks(
  blocker_id INTEGER NOT NULL, blocked_id INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(blocker_id, blocked_id));
CREATE TABLE IF NOT EXISTS comments(
  id INTEGER PRIMARY KEY, video_id INTEGER NOT NULL REFERENCES videos(id), user_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL, ip TEXT, created_at INTEGER NOT NULL, deleted_at INTEGER, deleted_by INTEGER);
CREATE INDEX IF NOT EXISTS comments_video ON comments(video_id);
CREATE TABLE IF NOT EXISTS views(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), video_id INTEGER NOT NULL REFERENCES videos(id),
  day TEXT NOT NULL, rate_cents INTEGER NOT NULL, ip TEXT, created_at INTEGER NOT NULL, UNIQUE(user_id, video_id, day));
CREATE INDEX IF NOT EXISTS views_video ON views(video_id);
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY, creator_id INTEGER NOT NULL, actor_id INTEGER NOT NULL, video_id INTEGER,
  type TEXT NOT NULL, ip TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS events_creator ON events(creator_id, created_at);
CREATE TABLE IF NOT EXISTS count_adjustments(
  id INTEGER PRIMARY KEY, target_type TEXT NOT NULL CHECK(target_type IN ('video','user')), target_id INTEGER NOT NULL,
  affected_user_id INTEGER NOT NULL, metric TEXT NOT NULL CHECK(metric IN ('likes','dislikes','followers')),
  delta INTEGER NOT NULL, reason TEXT NOT NULL, admin_id INTEGER NOT NULL, corrects_id INTEGER, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS ledger(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), amount_cents INTEGER NOT NULL CHECK(typeof(amount_cents)='integer'),
  bucket TEXT NOT NULL CHECK(bucket IN ('available','locked')), reason TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
  ref_type TEXT, ref_id INTEGER, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id);
CREATE TABLE IF NOT EXISTS tips(
  id INTEGER PRIMARY KEY, from_id INTEGER NOT NULL, to_id INTEGER NOT NULL, amount_cents INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS payouts(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), amount_cents INTEGER NOT NULL, fee_cents INTEGER NOT NULL,
  network TEXT NOT NULL CHECK(network IN ('TRC-20','ERC-20')), address TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('requested','under_review','sent','rejected')),
  tx_hash TEXT UNIQUE, reason TEXT, admin_id INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY, from_id INTEGER NOT NULL REFERENCES users(id), to_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER, removed_at INTEGER);
CREATE INDEX IF NOT EXISTS messages_pair ON messages(from_id, to_id);
CREATE TABLE IF NOT EXISTS notifications(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), type TEXT NOT NULL, actor_id INTEGER,
  text TEXT NOT NULL, link TEXT, created_at INTEGER NOT NULL, read_at INTEGER);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id);
CREATE TABLE IF NOT EXISTS reports(
  id INTEGER PRIMARY KEY, case_no TEXT UNIQUE, reporter_id INTEGER NOT NULL, target_type TEXT NOT NULL CHECK(target_type IN ('video','comment','user','message')),
  target_id INTEGER NOT NULL, target_user_id INTEGER NOT NULL, reason TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', snapshot TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_review','action_taken','dismissed')),
  action TEXT, resolution TEXT, admin_id INTEGER, created_at INTEGER NOT NULL, closed_at INTEGER);
CREATE TABLE IF NOT EXISTS bans(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), source TEXT NOT NULL CHECK(source IN ('admin','security_bot','report')),
  rule TEXT, reason TEXT NOT NULL, admin_id INTEGER, created_at INTEGER NOT NULL, lifted_at INTEGER, lifted_by INTEGER);
CREATE TABLE IF NOT EXISTS removals(
  id INTEGER PRIMARY KEY, target_type TEXT NOT NULL CHECK(target_type IN ('video','comment','message','profile')), target_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL, action TEXT NOT NULL, reason TEXT NOT NULL, previous TEXT, admin_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL, reversed_at INTEGER);
CREATE TABLE IF NOT EXISTS review_requests(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, decision_type TEXT NOT NULL CHECK(decision_type IN ('report','ban','removal','adjustment')),
  decision_id INTEGER NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','upheld','overturned')),
  response TEXT, admin_id INTEGER, created_at INTEGER NOT NULL, closed_at INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_review ON review_requests(decision_type, decision_id, user_id) WHERE status='open';
CREATE TABLE IF NOT EXISTS actions(id INTEGER PRIMARY KEY, user_id INTEGER, ip TEXT, type TEXT NOT NULL, target_id INTEGER, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS actions_user ON actions(type, user_id, created_at);
CREATE INDEX IF NOT EXISTS actions_ip ON actions(type, ip, created_at);
CREATE TABLE IF NOT EXISTS security_log(
  id INTEGER PRIMARY KEY, user_id INTEGER, ip TEXT, rule TEXT NOT NULL, detail TEXT NOT NULL, ban_id INTEGER, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS audit_log(
  id INTEGER PRIMARY KEY, actor TEXT NOT NULL, admin_id INTEGER, action TEXT NOT NULL, target_type TEXT, target_id INTEGER,
  old_value TEXT, new_value TEXT, reason TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS bot_replies(id INTEGER PRIMARY KEY, keyword TEXT NOT NULL, response TEXT NOT NULL);

CREATE TRIGGER IF NOT EXISTS ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT,'ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT,'ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT,'audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT,'audit log is append-only'); END;
`);

// Added after the first release. Additive only, so an existing data/app.db upgrades in place.
for (const [table, column, type] of [
  ['videos', 'kind', "TEXT NOT NULL DEFAULT 'video'"], // video (reel) | photo | story
  ['videos', 'expires_at', 'INTEGER'], ['users', 'is_private', 'INTEGER NOT NULL DEFAULT 0'],
  ['comments', 'parent_id', 'INTEGER'], ['messages', 'video_id', 'INTEGER'],
  ['videos', 'price_cents', 'INTEGER NOT NULL DEFAULT 0'], ['videos', 'opens_at', 'INTEGER'], // locked posts, time capsules
  ['comments', 'at_ms', 'INTEGER'], ['reactions', 'mood', 'TEXT'],
  ['users', 'totp_secret', 'TEXT'], ['users', 'totp_pending', 'TEXT'], ['users', 'totp_last', 'INTEGER NOT NULL DEFAULT 0'], ['users', 'recovery', 'TEXT'],
  ['users', 'deleted_at', 'INTEGER'], ['users', 'muted_until', 'INTEGER'], ['users', 'email', 'TEXT'], ['sessions', 'agent', 'TEXT'],
  ['users', 'personalize', 'INTEGER NOT NULL DEFAULT 1'], ['users', 'interests_reset_at', 'INTEGER NOT NULL DEFAULT 0'],
]) if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users(email) WHERE email IS NOT NULL;
CREATE TABLE IF NOT EXISTS email_requests(id INTEGER PRIMARY KEY, token_hash TEXT NOT NULL, poll_hash TEXT NOT NULL, kind TEXT NOT NULL, user_id INTEGER, data TEXT NOT NULL,
  ip TEXT NOT NULL, agent TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting', expires_at INTEGER NOT NULL);`);
db.exec(`
CREATE TABLE IF NOT EXISTS post_media(video_id INTEGER NOT NULL, position INTEGER NOT NULL, file TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, PRIMARY KEY(video_id, position));
CREATE TABLE IF NOT EXISTS follow_requests(follower_id INTEGER NOT NULL, followee_id INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(follower_id, followee_id));
CREATE TABLE IF NOT EXISTS saves(user_id INTEGER NOT NULL, video_id INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(user_id, video_id));
CREATE TABLE IF NOT EXISTS comment_likes(user_id INTEGER NOT NULL, comment_id INTEGER NOT NULL, ip TEXT, created_at INTEGER NOT NULL, PRIMARY KEY(user_id, comment_id));
CREATE TABLE IF NOT EXISTS watches(user_id INTEGER NOT NULL, video_id INTEGER NOT NULL, best_ratio REAL NOT NULL, times INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL, PRIMARY KEY(user_id, video_id));
CREATE TABLE IF NOT EXISTS hidden_posts(user_id INTEGER NOT NULL, video_id INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(user_id, video_id));
CREATE TABLE IF NOT EXISTS interest_visits(user_id INTEGER NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS interest_visits_user ON interest_visits(user_id, created_at);
CREATE TABLE IF NOT EXISTS screen_time(user_id INTEGER NOT NULL, day TEXT NOT NULL, seconds INTEGER NOT NULL DEFAULT 0, last_at INTEGER NOT NULL, PRIMARY KEY(user_id, day));
CREATE TABLE IF NOT EXISTS audit_chain(audit_id INTEGER PRIMARY KEY, hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS flags(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, user_id INTEGER, detail TEXT NOT NULL, day TEXT NOT NULL, created_at INTEGER NOT NULL, dismissed_at INTEGER, UNIQUE(kind, user_id, day));
CREATE TABLE IF NOT EXISTS watch_words(word TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS view_adjustments(id INTEGER PRIMARY KEY, video_id INTEGER NOT NULL, affected_user_id INTEGER NOT NULL, delta INTEGER NOT NULL, reason TEXT NOT NULL, admin_id INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tag_rules(tag TEXT PRIMARY KEY, rule TEXT NOT NULL CHECK(rule IN ('blocked','pinned')), created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS announcements(id INTEGER PRIMARY KEY, text TEXT NOT NULL, created_at INTEGER NOT NULL, ended_at INTEGER);
CREATE TABLE IF NOT EXISTS ads(id INTEGER PRIMARY KEY, name TEXT NOT NULL, advertiser TEXT NOT NULL, headline TEXT NOT NULL, link TEXT NOT NULL DEFAULT '', file TEXT, mime TEXT,
  placements TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('active','paused','deleted')), start_at INTEGER, end_at INTEGER, max_views INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS ad_events(ad_id INTEGER NOT NULL, viewer TEXT NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(ad_id, viewer, day, kind));
CREATE TABLE IF NOT EXISTS ad_hides(ad_id INTEGER NOT NULL, user_id INTEGER NOT NULL, reason TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, PRIMARY KEY(ad_id, user_id));
CREATE TABLE IF NOT EXISTS polls(video_id INTEGER PRIMARY KEY, options TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS poll_votes(video_id INTEGER NOT NULL, user_id INTEGER NOT NULL, choice INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(video_id, user_id));
CREATE TABLE IF NOT EXISTS unlocks(user_id INTEGER NOT NULL, video_id INTEGER NOT NULL, price_cents INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(user_id, video_id));
CREATE TABLE IF NOT EXISTS story_views(story_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(story_id, user_id));
`);
if (!db.prepare('PRAGMA table_info(watches)').all().some((c) => c.name === 'dwell_ms')) db.exec('ALTER TABLE watches ADD COLUMN dwell_ms INTEGER NOT NULL DEFAULT 0');

export const now = () => Date.now();
export const day = (ms) => new Date(ms).toISOString().slice(0, 10);
export const get = (sql, ...p) => db.prepare(sql).get(...p);
export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);

let depth = 0;
/** Run fn atomically. fn must be synchronous. Nested calls join the outer transaction. */
export function tx(fn) {
  if (depth) return fn();
  db.exec('BEGIN IMMEDIATE');
  depth++;
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    depth--;
  }
}
