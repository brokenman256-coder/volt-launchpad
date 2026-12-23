// Wallet, tips, payouts and the creator studio.
import { route } from '../http.js';
import { get, all, run, tx, now, day } from '../db.js';
import { fail, int, dollarsToCents, fmtUsd, userByName, userById, publicUser } from '../util.js';
import { entry, balances, tip, earningStatus } from '../ledger.js';
import { rateLimit } from '../security.js';
import { setting } from '../settings.js';
import { notify, notifyAdmins } from '../notify.js';
import { backupSoon } from '../backup.js';
import { blockedEither, followerCount, isAdmin } from '../social.js';

export const ADDRESS = {
  'TRC-20': /^T[1-9A-HJ-NP-Za-km-z]{33}$/,
  'ERC-20': /^0x[0-9a-fA-F]{40}$/,
};

export const walletOf = (userId) => ({
  ...balances(userId),
  ledger: all('SELECT id,amount_cents AS amount,bucket,reason,note,ref_type AS refType,ref_id AS refId,created_at AS createdAt FROM ledger WHERE user_id=? ORDER BY id DESC LIMIT 500', userId),
  payouts: all('SELECT id,amount_cents AS amount,fee_cents AS fee,network,address,status,tx_hash AS txHash,reason,created_at AS createdAt,updated_at AS updatedAt FROM payouts WHERE user_id=? ORDER BY id DESC LIMIT 200', userId),
});

route('GET', '/api/wallet', { auth: 'user' }, ({ user }) => ({ ...walletOf(user.id), earning: earningStatus(user.id) }));

route('POST', '/api/wallet/tip', { auth: 'user' }, ({ user, body }) => {
  const to = userByName(body.to);
  if (!to || to.banned_at || to.is_bot) fail(404, 'No creator with that username can receive tips');
  if (blockedEither(user.id, to.id)) fail(403, 'You cannot tip this account');
  const amount = dollarsToCents(body.amount);
  tip(user.id, to.id, amount);
  notify(to.id, 'tip', `@${user.username} tipped you ${fmtUsd(amount)}`, { actorId: user.id, link: '#/wallet' });
  return balances(user.id);
});

route('POST', '/api/wallet/payout', { auth: 'user' }, ({ user, body }) => {
  rateLimit('payout', user.id, 3600_000);
  const amount = dollarsToCents(body.amount);
  const network = String(body.network);
  const address = String(body.address ?? '').trim();
  if (!ADDRESS[network]) fail(400, 'Network must be TRC-20 or ERC-20');
  if (!ADDRESS[network].test(address))
    fail(400, network === 'TRC-20' ? 'A TRC-20 address starts with T and is 34 characters' : 'An ERC-20 address is 0x followed by 40 hex characters');
  const fee = setting('payout_fee_cents');
  const min = setting('min_payout_cents');
  if (amount < min) fail(400, `The minimum payout is ${fmtUsd(min)}`);
  if (amount <= fee) fail(400, `The amount must be more than the ${fmtUsd(fee)} fee`);
  const id = tx(() => {
    if (balances(user.id).available < amount) fail(402, 'Not enough available balance');
    const t = now();
    const pid = Number(run("INSERT INTO payouts(user_id,amount_cents,fee_cents,network,address,status,created_at,updated_at) VALUES(?,?,?,?,?,'requested',?,?)",
      user.id, amount, fee, network, address, t, t).lastInsertRowid);
    entry(user.id, -amount, 'payout_lock', { refType: 'payout', refId: pid });
    entry(user.id, amount, 'payout_lock', { bucket: 'locked', refType: 'payout', refId: pid });
    return pid;
  });
  notifyAdmins('payout', `@${user.username} requested a ${fmtUsd(amount)} payout`, '/admin#payouts');
  backupSoon('payout');
  return { id, ...balances(user.id) };
});

export function studio(userId, range) {
  if (![7, 28, 90].includes(range)) fail(400, 'range must be 7, 28 or 90');
  const today = Date.parse(`${day(now())}T00:00:00Z`);
  const days = Array.from({ length: range }, (_, i) => day(today - (range - 1 - i) * 86400_000));
  const since = today - (range - 1) * 86400_000;
  const zero = () => Object.fromEntries(days.map((d) => [d, 0]));
  const series = { followers: zero(), views: zero(), likes: zero(), dislikes: zero(), comments: zero(), earnings: zero() };
  const add = (name, ms, n) => { const d = day(ms); if (d in series[name]) series[name][d] += n; };
  const TYPES = { follow: ['followers', 1], unfollow: ['followers', -1], like: ['likes', 1], unlike: ['likes', -1],
    dislike: ['dislikes', 1], undislike: ['dislikes', -1], comment: ['comments', 1], uncomment: ['comments', -1] };
  for (const e of all(`SELECT e.type, e.created_at FROM events e JOIN users u ON u.id=e.actor_id AND u.banned_at IS NULL
      WHERE e.creator_id=? AND e.created_at>=?`, userId, since)) {
    if (TYPES[e.type]) add(TYPES[e.type][0], e.created_at, TYPES[e.type][1]);
  }
  for (const r of all('SELECT vw.created_at FROM views vw JOIN videos v ON v.id=vw.video_id WHERE v.user_id=? AND vw.created_at>=?', userId, since))
    add('views', r.created_at, 1);
  for (const a of all('SELECT metric,delta,created_at FROM count_adjustments WHERE affected_user_id=? AND created_at>=?', userId, since))
    add(a.metric, a.created_at, a.delta);
  for (const l of all("SELECT amount_cents,created_at FROM ledger WHERE user_id=? AND reason IN ('view_earnings','tip_received','unlock_earned') AND created_at>=?", userId, since))
    add('earnings', l.created_at, l.amount_cents);

  const mine = (sql) => get(sql, userId).n;
  const reaction = (kind) => mine(`SELECT COUNT(*) n FROM reactions r JOIN videos v ON v.id=r.video_id JOIN users u ON u.id=r.user_id AND u.banned_at IS NULL WHERE v.user_id=? AND r.kind='${kind}'`)
    + mine(`SELECT COALESCE(SUM(delta),0) n FROM count_adjustments WHERE affected_user_id=? AND metric='${kind}s'`);
  return {
    range, days,
    series: Object.fromEntries(Object.entries(series).map(([k, v]) => [k, days.map((d) => v[d])])),
    totals: {
      followers: followerCount(userId),
      views: mine('SELECT COUNT(*) n FROM views vw JOIN videos v ON v.id=vw.video_id WHERE v.user_id=?'),
      likes: Math.max(0, reaction('like')), dislikes: Math.max(0, reaction('dislike')),
      comments: mine('SELECT COUNT(*) n FROM comments c JOIN videos v ON v.id=c.video_id JOIN users u ON u.id=c.user_id AND u.banned_at IS NULL WHERE v.user_id=? AND c.deleted_at IS NULL'),
      earnings: mine("SELECT COALESCE(SUM(amount_cents),0) n FROM ledger WHERE user_id=? AND reason IN ('view_earnings','tip_received','unlock_earned')"),
    },
  };
}

route('GET', '/api/studio', { auth: 'user' }, ({ user, query }) => {
  let target = user;
  if (query.get('userId')) {
    const id = int(query.get('userId'));
    if (id !== user.id && !isAdmin(user)) fail(403, 'You can only see your own studio');
    target = userById(id) || fail(404, 'User not found');
  }
  return { user: publicUser(target), ...studio(target.id, int(query.get('range') || 7, 'range')) };
});
