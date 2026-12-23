// Append-only dollar ledger in integer cents. Balances are always SUM(rows).
import { get, run, tx, now } from './db.js';
import { fail } from './util.js';
import { followerCount } from './social.js';
import { setting } from './settings.js';

export function entry(userId, amount, reason, { bucket = 'available', refType = null, refId = null, note = '' } = {}) {
  if (!Number.isSafeInteger(amount)) throw new Error('money must be integer cents');
  return Number(run('INSERT INTO ledger(user_id,amount_cents,bucket,reason,note,ref_type,ref_id,created_at) VALUES(?,?,?,?,?,?,?,?)',
    userId, amount, bucket, reason, note, refType, refId, now()).lastInsertRowid);
}

export function balances(userId) {
  const r = get(`SELECT COALESCE(SUM(CASE WHEN bucket='available' THEN amount_cents END),0) available,
    COALESCE(SUM(CASE WHEN bucket='locked' THEN amount_cents END),0) locked FROM ledger WHERE user_id=?`, userId);
  return { available: r.available, locked: r.locked };
}

export function tip(fromId, toId, amount) {
  return tx(() => {
    if (fromId === toId) fail(400, 'You cannot tip yourself');
    if (amount <= 0) fail(400, 'Tip must be more than zero');
    if (balances(fromId).available < amount) fail(402, 'Not enough balance');
    const id = Number(run('INSERT INTO tips(from_id,to_id,amount_cents,created_at) VALUES(?,?,?,?)', fromId, toId, amount, now()).lastInsertRowid);
    entry(fromId, -amount, 'tip_sent', { refType: 'tip', refId: id });
    entry(toId, amount, 'tip_received', { refType: 'tip', refId: id });
    return id;
  });
}

/**
 * Pay the creator for a counted view. Each view stores the rate in force when it happened;
 * whole cents are credited as the running total (in thousandths of a cent) crosses them.
 */
/** Why a creator earns or does not, and the rate the next counted view gets. */
export function earningStatus(creatorId) {
  const followers = followerCount(creatorId);
  const views = get('SELECT COUNT(*) n FROM views w JOIN videos v ON v.id=w.video_id WHERE v.user_id=?', creatorId).n;
  const need = { followers: setting('earn_min_followers'), views: setting('earn_min_views') };
  const eligible = followers >= need.followers && views >= need.views;
  const budget = setting('earn_daily_budget_cents');
  const spent = get('SELECT COALESCE(SUM(rate_cents),0) n FROM views WHERE day=?', new Date(now()).toISOString().slice(0, 10)).n / 1000;
  const budgetLeft = !budget || spent + setting('earn_rate_cents_per_1000') / 1000 <= budget;
  return { eligible, budgetLeft, followers, views, need, rate: eligible && budgetLeft ? setting('earn_rate_cents_per_1000') : 0 };
}

export function creditViewEarnings(creatorId, viewId) {
  const owed = get('SELECT COALESCE(SUM(vw.rate_cents),0) n FROM views vw JOIN videos v ON v.id=vw.video_id WHERE v.user_id=?', creatorId).n;
  const paid = get("SELECT COALESCE(SUM(amount_cents),0) n FROM ledger WHERE user_id=? AND reason='view_earnings'", creatorId).n;
  const due = Math.floor(owed / 1000) - paid;
  if (due > 0) entry(creatorId, due, 'view_earnings', { refType: 'view', refId: viewId });
}
