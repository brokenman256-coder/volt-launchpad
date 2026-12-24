import { get, run } from './db.js';

/** name: [default, min, max] for numbers, [default] for strings. */
export const SETTINGS = {
  site_name: ['Velt'],
  maintenance_mode: [0, 0, 1],
  earn_rate_cents_per_1000: [100, 0, 100000],
  min_payout_cents: [1000, 1, 100000000],
  payout_fee_cents: [100, 0, 1000000],
  max_upload_mb: [100, 1, 200],
  max_video_seconds: [180, 5, 600],
  backup_interval_hours: [6, 1, 168],
  foryou_discovery_percent: [0, 0, 100],
  // How strongly each thing pulls a post up the For You feed (100 = normal).
  feed_weight_topics: [100, 0, 300],
  feed_weight_creator: [100, 0, 300],
  feed_weight_popular: [100, 0, 300],
  feed_weight_fresh: [100, 0, 300],
  feed_weight_now: [100, 0, 300], // what the person is into during this sitting
  flow_autonext: [1, 0, 1],
  // Who earns from views, and how much the site pays out in a day (0 = no limit).
  earn_min_followers: [0, 0, 1000000],
  earn_min_views: [0, 0, 1000000000],
  earn_daily_budget_cents: [0, 0, 100000000],
  monitor_minutes: [10, 1, 1440],
  mon_accounts_per_ip: [4, 2, 1000],
  mon_repeat_comments: [5, 2, 1000],
  // Master switches. Admins are never affected.
  signups_open: [1, 0, 1],
  uploads_enabled: [1, 0, 1],
  comments_enabled: [1, 0, 1],
  chat_enabled: [1, 0, 1],
  payments_enabled: [1, 0, 1], // tips, unlocking posts, withdrawal requests
  ads_enabled: [1, 0, 1],
  ads_every_n_posts: [4, 2, 50],
  // Security bot: going OVER a number bans the account immediately.
  sec_like_max: [30, 1, 100000],
  sec_dislike_max: [20, 1, 100000],
  sec_follow_max: [15, 1, 100000],
  sec_ip_multiplier: [3, 1, 1000],
  sec_window_seconds: [60, 5, 3600],
  sec_new_account_hours: [24, 1, 720],
  sec_new_burst_max: [8, 1, 100000],
  sec_signup_max_per_ip: [3, 1, 100000],
  sec_signup_window_minutes: [10, 1, 1440],
  sec_login_fail_max: [5, 2, 1000],
  sec_login_fail_ip_max: [12, 2, 100000],
  sec_login_window_minutes: [15, 1, 1440],
  sec_ring_size: [5, 2, 1000],
  sec_ring_window_minutes: [60, 1, 1440],
  // Rate limits (requests per window) answer 429 without banning.
  rl_register: [10, 1, 100000],
  rl_login: [20, 1, 100000],
  rl_like: [40, 1, 100000],
  rl_dislike: [30, 1, 100000],
  rl_follow: [25, 1, 100000],
  rl_comment: [12, 1, 100000],
  rl_upload: [10, 1, 100000],
  rl_chat: [30, 1, 100000],
  rl_report: [10, 1, 100000],
  rl_payout: [5, 1, 100000],
  rl_watch: [240, 1, 100000],
  rl_ad: [120, 1, 100000],
  rl_beat: [10, 1, 100000],
  rl_clienterr: [10, 1, 100000],
  rl_mail: [3, 1, 100000], // approval emails to one address per 10 minutes
};

export function setting(name) {
  const def = SETTINGS[name];
  const row = get('SELECT value FROM settings WHERE key=?', name);
  if (!row) return def[0];
  return typeof def[0] === 'number' ? Number(row.value) : row.value;
}

export const allSettings = () => Object.fromEntries(Object.keys(SETTINGS).map((k) => [k, setting(k)]));

export function saveSetting(name, value) {
  run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', name, String(value));
}
