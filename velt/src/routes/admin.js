import { route, sendFile } from '../http.js';
import { get, all, run, tx, now } from '../db.js';
import { fail, text, reasonText, int, dollarsToCents, fmtUsd, userById, userByName, publicUser } from '../util.js';
import { hashPassword } from '../auth.js';
import { TRUST_PROXY } from '../config.js';
import { banUser, unbanUser } from '../security.js';
import { notify, audit } from '../notify.js';
import { entry, balances } from '../ledger.js';
import { SETTINGS, allSettings, saveSetting, setting } from '../settings.js';
import { videoCard, videoCounts, followerCount } from '../social.js';
import { createBackup, listBackups, backupPaths, backupSoon, writeFullBackup } from '../backup.js';
import { cfStatus, saveCf, testConnection } from '../cloudflare.js';
import { walletOf, studio } from './money.js';
import { removeContent } from './reports.js';
import { updateProfile, saveAvatar } from './accounts.js';

const A = { auth: 'admin' };
const like = (q) => `%${String(q || '').slice(0, 60).replace(/[\\%_]/g, '\\$&')}%`;
const n = (sql) => get(sql).n;
const adminUser = (u) => ({ ...publicUser(u), role: u.role, banned: !!u.banned_at, createdAt: u.created_at, signupIp: u.signup_ip, followers: followerCount(u.id), twoFactor: !!u.totp_secret, email: u.email, mutedUntil: u.muted_until > Date.now() ? u.muted_until : null, ...balances(u.id) });
const targetUser = (params) => userById(int(params.id)) || fail(404, 'User not found');

/** The last 14 days, one number per day, days with nothing included. */
function daily() {
  const days = Array.from({ length: 14 }, (_, i) => new Date(now() - (13 - i) * 86400_000).toISOString().slice(0, 10));
  const series = (sql) => { const found = new Map(all(sql, days[0]).map((r) => [r.d, r.n])); return days.map((d) => found.get(d) || 0); };
  return {
    days,
    signups: series("SELECT date(created_at/1000,'unixepoch') d, COUNT(*) n FROM users WHERE is_bot=0 AND date(created_at/1000,'unixepoch')>=? GROUP BY d"),
    views: series('SELECT day d, COUNT(*) n FROM views WHERE day>=? GROUP BY day'),
    posts: series("SELECT date(created_at/1000,'unixepoch') d, COUNT(*) n FROM videos WHERE status='active' AND date(created_at/1000,'unixepoch')>=? GROUP BY d"),
    minutes: series('SELECT day d, ROUND(SUM(seconds)/60.0) n FROM screen_time WHERE day>=? GROUP BY day'),
  };
}

route('GET', '/api/admin/overview', A, ({ req }) => ({
  daily: daily(),
  // Behind a tunnel without this setting, every visitor looks like one IP and the signup rule bans real people.
  proxyWarning: !TRUST_PROXY && !!(req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip']),
  users: n('SELECT COUNT(*) n FROM users'), videos: n("SELECT COUNT(*) n FROM videos WHERE status IN ('active','hidden')"),
  comments: n('SELECT COUNT(*) n FROM comments WHERE deleted_at IS NULL'), messages: n('SELECT COUNT(*) n FROM messages'),
  openReports: n("SELECT COUNT(*) n FROM reports WHERE status IN ('open','in_review')"),
  openReviews: n("SELECT COUNT(*) n FROM review_requests WHERE status='open'"),
  pendingPayouts: n("SELECT COUNT(*) n FROM payouts WHERE status IN ('requested','under_review')"),
  totalAvailable: n("SELECT COALESCE(SUM(amount_cents),0) n FROM ledger WHERE bucket='available'"),
  totalLocked: n("SELECT COALESCE(SUM(amount_cents),0) n FROM ledger WHERE bucket='locked'"),
  cloudflare: cfStatus().mode,
}));

route('GET', '/api/admin/users', A, ({ query }) => ({
  users: all("SELECT * FROM users WHERE username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT 200", like(query.get('q')), like(query.get('q'))).map(adminUser),
}));

route('GET', '/api/admin/users/:id', A, ({ params }) => {
  const u = targetUser(params);
  return {
    user: { ...adminUser(u), bio: u.bio, website: u.website, isBot: !!u.is_bot }, wallet: walletOf(u.id), studio: studio(u.id, 28),
    videos: all("SELECT * FROM videos WHERE user_id=? AND status<>'uploading' ORDER BY id DESC", u.id).map((v) => videoCard(v, null)),
    bans: all('SELECT * FROM bans WHERE user_id=? ORDER BY id DESC', u.id),
    recent: all('SELECT type,ip,target_id AS targetId,created_at AS createdAt FROM actions WHERE user_id=? ORDER BY id DESC LIMIT 50', u.id),
    engagement: {
      likes: all('SELECT video_id AS videoId,kind,ip,created_at AS createdAt FROM reactions WHERE user_id=? ORDER BY created_at DESC LIMIT 30', u.id),
      follows: all('SELECT followee_id AS userId,ip,created_at AS createdAt FROM follows WHERE follower_id=? ORDER BY created_at DESC LIMIT 30', u.id),
    },
  };
});

route('PATCH', '/api/admin/users/:id', A, async ({ user, params, body }) => {
  const u = targetUser(params);
  const reason = text(body.reason, { name: 'Reason', max: 500 });
  const hash = body.password ? await hashPassword(body.password) : null;
  tx(() => {
    const change = updateProfile(u.id, body);
    if (hash) {
      run('UPDATE users SET pass_hash=? WHERE id=?', hash, u.id);
      run('DELETE FROM sessions WHERE user_id=? AND user_id<>?', u.id, user.id);
      change.after.password = 'reset';
    }
    audit({ adminId: user.id, action: 'edit_profile', targetType: 'user', targetId: u.id, oldValue: change.before, newValue: change.after, reason });
  });
  return { ok: true };
});

route('POST', '/api/admin/users/:id/ban', A, ({ user, params, body }) => {
  const u = targetUser(params);
  if (u.id === user.id) fail(400, 'You cannot ban yourself');
  if (u.role === 'admin') fail(400, 'Remove admin rights before banning an admin');
  const reason = reasonText(body.reason);
  if (!banUser(u.id, { source: 'admin', reason, adminId: user.id })) fail(409, 'That account is already banned');
  notify(u.id, 'ban', `Your account was banned: ${reason}`, { link: '#/cases' });
  return { ok: true };
});

route('POST', '/api/admin/users/:id/unban', A, ({ user, params, body }) => {
  const u = targetUser(params);
  unbanUser(u.id, user.id, text(body.reason, { name: 'Reason', max: 500 }));
  notify(u.id, 'unban', 'Your account was unbanned');
  return { ok: true };
});

route('POST', '/api/admin/users/:id/role', A, ({ user, params, body }) => {
  const u = targetUser(params);
  const role = body.role === 'admin' ? 'admin' : body.role === 'user' ? 'user' : fail(400, 'role must be admin or user');
  if (u.is_bot || u.banned_at) fail(400, 'That account cannot be an admin');
  if (role === 'user' && u.role === 'admin' && n("SELECT COUNT(*) n FROM users WHERE role='admin'") <= 1) fail(400, 'Velt needs at least one admin');
  tx(() => {
    run('UPDATE users SET role=? WHERE id=?', role, u.id);
    audit({ adminId: user.id, action: 'set_role', targetType: 'user', targetId: u.id, oldValue: u.role, newValue: role });
  });
  return { ok: true };
});

route('POST', '/api/admin/users/:id/wallet', A, ({ user, params, body }) => {
  const u = targetUser(params);
  const reason = reasonText(body.reason);
  const cents = dollarsToCents(body.amount);
  if (!cents) fail(400, 'Amount must be more than zero');
  if (!['credit', 'debit'].includes(body.direction)) fail(400, "direction must be 'credit' or 'debit'");
  const delta = body.direction === 'credit' ? cents : -cents;
  tx(() => {
    const before = balances(u.id).available;
    if (before + delta < 0) fail(402, 'That debit is larger than the available balance');
    const id = entry(u.id, delta, 'admin_adjustment', { refType: 'admin', refId: user.id, note: reason });
    audit({ adminId: user.id, action: 'wallet_adjustment', targetType: 'ledger', targetId: id, oldValue: before, newValue: before + delta, reason });
  });
  notify(u.id, 'wallet', `An admin ${delta > 0 ? 'credited' : 'debited'} ${fmtUsd(cents)}: ${reason}`, { link: '#/wallet' });
  backupSoon('wallet');
  return balances(u.id);
});

/** The only way a human can change a public like, dislike or follower count. */
route('POST', '/api/admin/adjust', A, ({ user, body }) => {
  const reason = reasonText(body.reason);
  const delta = int(body.delta, 'delta');
  if (!delta || Math.abs(delta) > 1_000_000) fail(400, 'delta must be a non-zero number up to 1,000,000');
  const id = int(body.targetId, 'targetId');
  const { targetType, metric } = body;
  let affected, current;
  if (targetType === 'video' && ['likes', 'dislikes', 'views'].includes(metric)) {
    affected = (get('SELECT user_id FROM videos WHERE id=?', id) || fail(404, 'Video not found')).user_id;
    current = videoCounts(id)[metric];
  } else if (targetType === 'user' && metric === 'followers') {
    affected = (userById(id) || fail(404, 'User not found')).id;
    current = followerCount(id);
  } else fail(400, 'Adjust likes, dislikes or views on a video, or followers on a user');
  if (current + delta < 0) fail(400, 'A count cannot go below zero');
  tx(() => {
    if (metric === 'views') {
      run('INSERT INTO view_adjustments(video_id,affected_user_id,delta,reason,admin_id,created_at) VALUES(?,?,?,?,?,?)', id, affected, delta, reason, user.id, now());
    } else run('INSERT INTO count_adjustments(target_type,target_id,affected_user_id,metric,delta,reason,admin_id,created_at) VALUES(?,?,?,?,?,?,?,?)',
      targetType, id, affected, metric, delta, reason, user.id, now());
    audit({ adminId: user.id, action: `adjust_${metric}`, targetType, targetId: id, oldValue: current, newValue: current + delta, reason });
  });
  notify(affected, 'adjustment', `An admin changed your ${metric} by ${delta > 0 ? '+' : ''}${delta}: ${reason}`, { link: '#/cases' });
  return { count: current + delta };
});

route('GET', '/api/admin/videos', A, ({ query }) => ({
  videos: all(`SELECT v.* FROM videos v JOIN users u ON u.id=v.user_id WHERE v.status<>'uploading' AND (v.caption LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\')
    ORDER BY v.id DESC LIMIT 200`, like(query.get('q')), like(query.get('q'))).map((v) => videoCard(v, null)),
}));

route('POST', '/api/admin/videos/:id/:action', A, ({ user, params, body }) => {
  const v = get("SELECT * FROM videos WHERE id=? AND status<>'uploading'", int(params.id)) || fail(404, 'Video not found');
  const { action } = params;
  if (action === 'hide' || action === 'delete') {
    const reason = reasonText(body.reason);
    tx(() => removeContent('video', v.id, user.id, reason, action));
  } else if (action === 'restore') {
    if (v.status === 'active') fail(409, 'That video is already visible');
    tx(() => {
      for (const r of all("SELECT * FROM removals WHERE target_type='video' AND target_id=? AND reversed_at IS NULL", v.id))
        run('UPDATE removals SET reversed_at=? WHERE id=?', now(), r.id);
      run("UPDATE videos SET status='active' WHERE id=?", v.id);
      audit({ adminId: user.id, action: 'restore_video', targetType: 'video', targetId: v.id, oldValue: v.status, newValue: 'active' });
    });
  } else if (action === 'feature') {
    const on = body.featured ? 1 : 0;
    if (on && v.status !== 'active') fail(409, 'Only visible videos can be featured');
    tx(() => {
      run('UPDATE videos SET featured=? WHERE id=?', on, v.id);
      audit({ adminId: user.id, action: on ? 'feature_video' : 'unfeature_video', targetType: 'video', targetId: v.id, oldValue: v.featured, newValue: on });
    });
  } else fail(404, 'Unknown action');
  return { ok: true };
});

route('GET', '/api/admin/comments', A, ({ query }) => ({
  comments: all(`SELECT c.id,c.body,c.video_id AS videoId,c.created_at AS createdAt,c.deleted_at AS deletedAt,c.ip,u.username FROM comments c JOIN users u ON u.id=c.user_id
    WHERE c.body LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\' ORDER BY c.id DESC LIMIT 200`, like(query.get('q')), like(query.get('q'))),
}));
route('POST', '/api/admin/comments/:id/delete', A, ({ user, params, body }) => {
  const reason = text(body.reason, { name: 'Reason', max: 500 }) || 'Removed by admin';
  tx(() => removeContent('comment', int(params.id), user.id, reason));
  return { ok: true };
});

route('GET', '/api/admin/payouts', A, () => ({
  payouts: all(`SELECT p.id,p.amount_cents AS amount,p.fee_cents AS fee,p.network,p.address,p.status,p.tx_hash AS txHash,p.reason,p.created_at AS createdAt,u.username
    FROM payouts p JOIN users u ON u.id=p.user_id ORDER BY p.status IN ('requested','under_review') DESC, p.id DESC LIMIT 300`),
}));

const TX = { 'TRC-20': /^[0-9a-fA-F]{64}$/, 'ERC-20': /^0x[0-9a-fA-F]{64}$/ };

/** requested -> under_review (approve) -> sent (needs the hash of a transfer you made yourself) | rejected */
route('POST', '/api/admin/payouts/:id/:action', A, ({ user, params, body }) => {
  const id = int(params.id);
  const { action } = params;
  if (!['approve', 'sent', 'reject'].includes(action)) fail(404, 'Unknown action');
  const p = tx(() => {
    const p = get('SELECT * FROM payouts WHERE id=?', id) || fail(404, 'Payout not found');
    const t = now();
    let status, hash = null, reason = null;
    if (action === 'approve') {
      if (p.status !== 'requested') fail(409, `This payout is ${p.status}`);
      status = 'under_review';
    } else if (action === 'sent') {
      if (p.status !== 'under_review') fail(409, p.status === 'requested' ? 'Approve the payout first' : `This payout is ${p.status}`);
      hash = String(body.txHash ?? '').trim();
      if (!hash) fail(400, 'A transaction hash is required');
      if (!TX[p.network].test(hash)) fail(400, p.network === 'TRC-20' ? 'A TRON transaction hash is 64 hex characters' : 'An Ethereum transaction hash is 0x followed by 64 hex characters');
      if (get('SELECT 1 FROM payouts WHERE lower(tx_hash)=lower(?)', hash)) fail(409, 'That transaction hash is already on another payout');
      status = 'sent';
      entry(p.user_id, -p.amount_cents, 'payout_sent', { bucket: 'locked', refType: 'payout', refId: id });
    } else {
      if (!['requested', 'under_review'].includes(p.status)) fail(409, `This payout is ${p.status}`);
      reason = reasonText(body.reason);
      status = 'rejected';
      entry(p.user_id, -p.amount_cents, 'payout_refund', { bucket: 'locked', refType: 'payout', refId: id, note: reason });
      entry(p.user_id, p.amount_cents, 'payout_refund', { refType: 'payout', refId: id, note: reason });
    }
    run('UPDATE payouts SET status=?, tx_hash=?, reason=?, admin_id=?, updated_at=? WHERE id=?', status, hash, reason, user.id, t, id);
    audit({ adminId: user.id, action: `payout_${action}`, targetType: 'payout', targetId: id, oldValue: p.status, newValue: hash ? `${status} ${hash}` : status, reason });
    return { ...p, status, reason };
  });
  const what = p.status === 'under_review' ? 'is under review' : p.status === 'sent' ? 'was sent' : `was rejected: ${p.reason}`;
  notify(p.user_id, 'payout', `Your ${fmtUsd(p.amount_cents)} payout ${what}`, { link: '#/wallet' });
  backupSoon('payout');
  return { status: p.status };
});

route('GET', '/api/admin/security', A, () => ({
  events: all(`SELECT s.id,s.rule,s.detail,s.ip,s.created_at AS createdAt,s.user_id AS userId,u.username,u.banned_at AS bannedAt
    FROM security_log s LEFT JOIN users u ON u.id=s.user_id ORDER BY s.id DESC LIMIT 300`),
}));

route('GET', '/api/admin/settings', A, () => ({ settings: allSettings() }));
route('PUT', '/api/admin/settings', A, ({ user, body }) => {
  const changes = [];
  for (const [key, def] of Object.entries(SETTINGS)) {
    if (body[key] === undefined) continue;
    let value;
    if (typeof def[0] === 'number') {
      value = int(body[key], key);
      if (value < def[1] || value > def[2]) fail(400, `${key} must be between ${def[1]} and ${def[2]}`);
    } else value = text(body[key], { name: key, min: 1, max: 40 });
    if (value !== setting(key)) changes.push([key, setting(key), value]);
  }
  tx(() => {
    for (const [key, old, value] of changes) {
      saveSetting(key, value);
      audit({ adminId: user.id, action: 'setting', targetType: key, oldValue: old, newValue: value });
    }
  });
  return { settings: allSettings() };
});

route('GET', '/api/admin/audit', A, () => ({
  entries: all(`SELECT a.id,a.actor,u.username AS admin,a.action,a.target_type AS targetType,a.target_id AS targetId,a.old_value AS oldValue,a.new_value AS newValue,
    a.reason,a.created_at AS createdAt FROM audit_log a LEFT JOIN users u ON u.id=a.admin_id ORDER BY a.id DESC LIMIT 500`),
}));

route('GET', '/api/admin/backups', A, () => ({ backups: listBackups() }));
route('POST', '/api/admin/backups', A, ({ user }) => {
  const name = createBackup('manual');
  audit({ adminId: user.id, action: 'backup_created', newValue: name });
  return { name };
});
route('GET', '/api/admin/backups/:name', { auth: 'admin', raw: true }, async ({ req, res, user, params, query }) => {
  const p = backupPaths(params.name) || fail(404, 'Backup not found');
  const full = query.get('type') === 'full';
  audit({ adminId: user.id, action: 'backup_download', newValue: `${params.name} (${full ? 'full' : 'database'})` });
  if (!full) return sendFile(req, res, p.db, 'application/octet-stream', { 'Content-Disposition': `attachment; filename="${params.name}.db"` });
  res.writeHead(200, { 'Content-Type': 'application/x-tar', 'Content-Disposition': `attachment; filename="velt-${params.name}.tar"` });
  await writeFullBackup(params.name, res);
});

route('GET', '/api/admin/cloudflare', A, () => cfStatus());
route('PUT', '/api/admin/cloudflare', A, ({ user, body }) => {
  saveCf(body);
  audit({ adminId: user.id, action: 'cloudflare_settings', newValue: { mode: cfStatus().mode } });
  return cfStatus();
});
route('POST', '/api/admin/cloudflare/test', A, async () => testConnection());

/* ---------- the editable bot: admins only ---------- */

export function ensureBot() {
  if (get('SELECT 1 FROM users WHERE is_bot=1')) return;
  let name = 'veltbot';
  while (userByName(name)) name += '_';
  run('INSERT INTO users(username,display_name,bio,pass_hash,is_bot,created_at) VALUES(?,?,?,NULL,1,?)', name, 'Velt Bot', 'I am the Velt bot. Send me "help".', now());
  if (!get('SELECT 1 FROM bot_replies')) run('INSERT INTO bot_replies(keyword,response) VALUES(?,?)', 'help', 'Hi! Upload a video with the + button. Money lives in Wallet, and every Report can be tracked under My cases.');
}
const theBot = () => get('SELECT * FROM users WHERE is_bot=1');
const botEnabled = () => get("SELECT value FROM settings WHERE key='bot_enabled'")?.value !== '0';
const botState = () => {
  const b = theBot();
  return { bot: { ...publicUser(b), bio: b.bio, website: b.website }, enabled: botEnabled(), replies: all('SELECT keyword,response FROM bot_replies ORDER BY id') };
};

route('GET', '/api/bot', A, () => botState());

route('PUT', '/api/bot', A, ({ user, body }) => {
  let replies = null;
  if (body.replies !== undefined) {
    if (!Array.isArray(body.replies) || body.replies.length > 30) fail(400, 'Up to 30 keyword replies');
    replies = body.replies.map((r) => [text(r?.keyword, { name: 'Keyword', min: 1, max: 60 }), text(r?.response, { name: 'Response', min: 1, max: 500 })]);
  }
  tx(() => {
    const before = botState();
    updateProfile(theBot().id, body);
    if (typeof body.enabled === 'boolean') run("INSERT INTO settings(key,value) VALUES('bot_enabled',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", body.enabled ? '1' : '0');
    if (replies) {
      run('DELETE FROM bot_replies');
      for (const r of replies) run('INSERT INTO bot_replies(keyword,response) VALUES(?,?)', ...r);
    }
    audit({ actor: 'bot', adminId: user.id, action: 'bot_edit', targetType: 'user', targetId: theBot().id, oldValue: before, newValue: botState() });
  });
  backupSoon('bot');
  return botState();
});

/** An admin orders the bot to change someone's profile. */
route('POST', '/api/bot/order', A, ({ user, body }) => {
  if (!botEnabled()) fail(409, 'The bot is switched off');
  const u = userByName(body.username) || fail(404, 'No user with that username');
  if (u.role === 'admin' && u.id !== user.id) fail(403, 'The bot does not edit other admins');
  const changes = {};
  for (const [from, to] of [['newUsername', 'username'], ['displayName', 'displayName'], ['bio', 'bio'], ['website', 'website']])
    if (typeof body[from] === 'string' && (body[from] !== '' || body.clear?.includes?.(to))) changes[to] = body[from];
  if (!Object.keys(changes).length) fail(400, 'Tell the bot what to change');
  tx(() => {
    const { before, after } = updateProfile(u.id, changes);
    audit({ actor: 'bot', adminId: user.id, action: 'bot_profile_change', targetType: 'user', targetId: u.id, oldValue: before, newValue: after });
  });
  notify(u.id, 'bot', 'The Velt bot updated your profile on an admin’s instruction');
  backupSoon('bot');
  return { user: publicUser(userById(u.id)) };
});

route('PUT', '/api/bot/avatar/:username', { auth: 'admin', raw: true }, async ({ req, user, params }) => {
  const u = userByName(params.username) || fail(404, 'User not found');
  if (u.role === 'admin' && u.id !== user.id) fail(403, 'The bot does not edit other admins');
  if (!u.is_bot && !botEnabled()) fail(409, 'The bot is switched off');
  const name = await saveAvatar(req, u.id);
  audit({ actor: 'bot', adminId: user.id, action: 'bot_avatar_change', targetType: 'user', targetId: u.id, oldValue: u.avatar, newValue: name });
  backupSoon('bot');
  return { avatar: name };
});
