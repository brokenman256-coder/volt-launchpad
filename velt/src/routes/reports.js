// Reports, case tracking and review requests (users), plus the two admin queues.
import { route } from '../http.js';
import { get, all, run, tx, now } from '../db.js';
import { fail, text, reasonText, int, userById, publicUser } from '../util.js';
import { rateLimit, banUser, unbanUser } from '../security.js';
import { notify, notifyAdmins, audit } from '../notify.js';
import { canSeeVideo, addEvent } from '../social.js';

export const REASONS = ['spam', 'fake likes or followers', 'harassment', 'hate', 'nudity', 'violence', 'scam', 'impersonation', 'other'];

function target(type, id, viewer) {
  if (type === 'video') {
    const v = get('SELECT * FROM videos WHERE id=?', id);
    if (canSeeVideo(v, viewer)) return { userId: v.user_id, snapshot: v.caption || `Video #${v.id}` };
  } else if (type === 'comment') {
    const c = get('SELECT * FROM comments WHERE id=? AND deleted_at IS NULL', id);
    if (c && canSeeVideo(get('SELECT * FROM videos WHERE id=?', c.video_id), viewer)) return { userId: c.user_id, snapshot: c.body };
  } else if (type === 'user') {
    const u = userById(id);
    if (u) return { userId: u.id, snapshot: `@${u.username} · ${u.display_name} · ${u.bio}` };
  } else if (type === 'message') {
    const m = get('SELECT * FROM messages WHERE id=? AND to_id=? AND removed_at IS NULL', id, viewer.id);
    if (m) return { userId: m.from_id, snapshot: m.body };
  }
  fail(404, 'That content could not be found');
}

route('POST', '/api/reports', { auth: 'user' }, ({ user, body }) => {
  rateLimit('report', user.id, 3600_000);
  if (!['video', 'comment', 'user', 'message'].includes(body.targetType)) fail(400, 'Unknown report type');
  if (!REASONS.includes(body.reason)) fail(400, 'Pick a reason from the list');
  const note = text(body.note, { name: 'Note', max: 1000 });
  const targetId = int(body.targetId, 'targetId');
  const t = target(body.targetType, targetId, user);
  if (t.userId === user.id) fail(400, 'You cannot report yourself');
  const caseNo = tx(() => {
    const id = Number(run('INSERT INTO reports(reporter_id,target_type,target_id,target_user_id,reason,note,snapshot,created_at) VALUES(?,?,?,?,?,?,?,?)',
      user.id, body.targetType, targetId, t.userId, body.reason, note, t.snapshot, now()).lastInsertRowid);
    const no = `VLT-${String(id).padStart(6, '0')}`;
    run('UPDATE reports SET case_no=? WHERE id=?', no, id);
    return no;
  });
  notifyAdmins('report', `New report ${caseNo}: ${body.reason}`, '/admin#reports');
  return { caseNo, status: 'open' };
});

const latestReview = (type, id, userId) =>
  get('SELECT id,status,body,response,created_at AS createdAt FROM review_requests WHERE decision_type=? AND decision_id=? AND user_id=? ORDER BY id DESC LIMIT 1', type, id, userId) || null;

/** Everything the signed-in person can track or ask a second look at. */
export function casesFor(userId) {
  const withReview = (type, rows, can) => rows.map((r) => {
    const review = latestReview(type, r.id, userId);
    return { ...r, review, canRequestReview: can(r) && review?.status !== 'open' };
  });
  return {
    reports: withReview('report', all(`SELECT id,case_no AS caseNo,target_type AS targetType,reason,note,status,resolution,created_at AS createdAt,closed_at AS closedAt
      FROM reports WHERE reporter_id=? ORDER BY id DESC`, userId), (r) => ['action_taken', 'dismissed'].includes(r.status)),
    bans: withReview('ban', all('SELECT id,source,rule,reason,created_at AS createdAt,lifted_at AS liftedAt FROM bans WHERE user_id=? ORDER BY id DESC', userId), (b) => !b.liftedAt),
    removals: withReview('removal', all(`SELECT id,target_type AS targetType,target_id AS targetId,action,reason,created_at AS createdAt,reversed_at AS reversedAt
      FROM removals WHERE user_id=? ORDER BY id DESC`, userId), (r) => !r.reversedAt),
    adjustments: withReview('adjustment', all(`SELECT a.id,a.target_type AS targetType,a.target_id AS targetId,a.metric,a.delta,a.reason,a.created_at AS createdAt,
      EXISTS(SELECT 1 FROM count_adjustments c WHERE c.corrects_id=a.id) AS corrected
      FROM count_adjustments a WHERE a.affected_user_id=? AND a.corrects_id IS NULL ORDER BY a.id DESC`, userId), (a) => !a.corrected),
  };
}

route('GET', '/api/cases', { auth: 'appeal' }, ({ user }) => casesFor(user.id));

route('POST', '/api/review-requests', { auth: 'appeal' }, ({ user, body }) => {
  rateLimit('report', `review:${user.id}`, 3600_000);
  const type = String(body.type);
  const group = { report: 'reports', ban: 'bans', removal: 'removals', adjustment: 'adjustments' }[type];
  if (!group) fail(400, 'Unknown decision type');
  const id = int(body.id);
  const item = casesFor(user.id)[group].find((x) => x.id === id);
  if (!item) fail(404, 'Decision not found');
  if (!item.canRequestReview) fail(409, item.review?.status === 'open' ? 'You already have an open request for this decision' : 'This decision cannot be reviewed');
  const why = text(body.body, { name: 'Your explanation', min: 3, max: 2000 });
  const rid = Number(run('INSERT INTO review_requests(user_id,decision_type,decision_id,body,created_at) VALUES(?,?,?,?,?)', user.id, type, id, why, now()).lastInsertRowid);
  notifyAdmins('review', `@${user.username} requested a review`, '/admin#reviews');
  return { id: rid, status: 'open' };
});

/* ---------- removals shared by the dashboard and the report queue ---------- */

export function removeContent(type, id, adminId, reason, action = 'remove') {
  const t = now();
  let userId, previous = null;
  if (type === 'video') {
    const v = get("SELECT * FROM videos WHERE id=? AND status IN ('active','hidden')", id) || fail(409, 'That video is already removed');
    if (action === 'hide' && v.status === 'hidden') fail(409, 'That video is already hidden');
    userId = v.user_id;
    previous = v.status;
    run('UPDATE videos SET status=?, featured=0 WHERE id=?', action === 'hide' ? 'hidden' : 'deleted', id);
  } else if (type === 'comment') {
    const c = get('SELECT * FROM comments WHERE id=? AND deleted_at IS NULL', id) || fail(409, 'That comment is already removed');
    userId = c.user_id;
    run('UPDATE comments SET deleted_at=?, deleted_by=? WHERE id=?', t, adminId, id);
    addEvent(get('SELECT user_id FROM videos WHERE id=?', c.video_id).user_id, c.user_id, 'uncomment', 'admin', c.video_id);
  } else if (type === 'message') {
    const m = get('SELECT * FROM messages WHERE id=? AND removed_at IS NULL', id) || fail(409, 'That message is already removed');
    userId = m.from_id;
    run('UPDATE messages SET removed_at=? WHERE id=?', t, id);
  } else {
    const u = userById(id) || fail(404, 'User not found');
    userId = u.id;
    previous = JSON.stringify({ bio: u.bio, avatar: u.avatar, website: u.website });
    run("UPDATE users SET bio='', avatar=NULL, website='' WHERE id=?", id);
  }
  const kind = type === 'user' ? 'profile' : type;
  run('INSERT INTO removals(target_type,target_id,user_id,action,reason,previous,admin_id,created_at) VALUES(?,?,?,?,?,?,?,?)', kind, id, userId, action, reason, previous, adminId, t);
  audit({ adminId, action: `${action}_${kind}`, targetType: kind, targetId: id, oldValue: previous ?? 'visible', newValue: action === 'hide' ? 'hidden' : 'removed', reason });
  notify(userId, 'removal', `An admin ${action === 'hide' ? 'hid' : 'removed'} your ${kind}: ${reason}`, { link: '#/cases' });
}

export function restoreRemoval(r, adminId, reason) {
  if (r.target_type === 'video') run('UPDATE videos SET status=? WHERE id=?', r.previous || 'active', r.target_id);
  else if (r.target_type === 'comment') {
    const c = get('SELECT * FROM comments WHERE id=?', r.target_id);
    run('UPDATE comments SET deleted_at=NULL, deleted_by=NULL WHERE id=?', r.target_id);
    addEvent(get('SELECT user_id FROM videos WHERE id=?', c.video_id).user_id, c.user_id, 'comment', 'admin', c.video_id);
  } else if (r.target_type === 'message') run('UPDATE messages SET removed_at=NULL WHERE id=?', r.target_id);
  else {
    const p = JSON.parse(r.previous);
    run('UPDATE users SET bio=?, avatar=?, website=? WHERE id=?', p.bio, p.avatar, p.website, r.target_id);
  }
  run('UPDATE removals SET reversed_at=? WHERE id=?', now(), r.id);
  audit({ adminId, action: `restore_${r.target_type}`, targetType: r.target_type, targetId: r.target_id, oldValue: 'removed', newValue: 'visible', reason });
}

/* ---------- admin queues ---------- */

const reportRow = (r) => ({
  id: r.id, caseNo: r.case_no, targetType: r.target_type, targetId: r.target_id, reason: r.reason, note: r.note, snapshot: r.snapshot,
  status: r.status, resolution: r.resolution, action: r.action, createdAt: r.created_at,
  reporter: publicUser(userById(r.reporter_id)), targetUser: publicUser(userById(r.target_user_id)),
});

route('GET', '/api/admin/reports', { auth: 'admin' }, () => ({
  reports: all("SELECT * FROM reports ORDER BY status IN ('open','in_review') DESC, id DESC LIMIT 300").map(reportRow),
}));

route('GET', '/api/admin/reports/:id', { auth: 'admin' }, ({ params }) => {
  const id = int(params.id);
  run("UPDATE reports SET status='in_review' WHERE id=? AND status='open'", id);
  const r = get('SELECT * FROM reports WHERE id=?', id) || fail(404, 'Report not found');
  let content = null;
  if (r.target_type === 'video') content = get('SELECT id,caption,status FROM videos WHERE id=?', r.target_id);
  if (r.target_type === 'comment') content = get('SELECT id,body,video_id AS videoId,deleted_at AS removedAt FROM comments WHERE id=?', r.target_id);
  if (r.target_type === 'message') content = get('SELECT id,body,removed_at AS removedAt FROM messages WHERE id=?', r.target_id);
  if (r.target_type === 'user') content = get('SELECT id,username,bio,website FROM users WHERE id=?', r.target_id);
  return { report: reportRow(r), content };
});

route('POST', '/api/admin/reports/:id/close', { auth: 'admin' }, ({ user, params, body }) => {
  const reason = reasonText(body.reason);
  const action = String(body.action);
  if (!['remove', 'ban', 'dismiss', 'action_taken'].includes(action)) fail(400, 'Unknown action');
  const r = get("SELECT * FROM reports WHERE id=? AND status IN ('open','in_review')", int(params.id)) || fail(409, 'That case is already closed');
  const status = action === 'dismiss' ? 'dismissed' : 'action_taken';
  tx(() => {
    if (action === 'remove') removeContent(r.target_type, r.target_id, user.id, reason);
    if (action === 'ban') {
      if (userById(r.target_user_id).role === 'admin') fail(400, 'Remove admin rights before banning an admin');
      if (!banUser(r.target_user_id, { source: 'report', rule: r.case_no, reason, adminId: user.id })) fail(409, 'That user is already banned');
    }
    run('UPDATE reports SET status=?, action=?, resolution=?, admin_id=?, closed_at=? WHERE id=?', status, action, reason, user.id, now(), r.id);
    audit({ adminId: user.id, action: 'close_report', targetType: 'report', targetId: r.id, oldValue: r.status, newValue: `${status}:${action}`, reason });
  });
  notify(r.reporter_id, 'report', `Your report ${r.case_no} was closed: ${status.replace('_', ' ')}. ${reason}`, { link: '#/cases' });
  return { ok: true };
});

function describeDecision(type, id) {
  const table = { report: 'reports', ban: 'bans', removal: 'removals', adjustment: 'count_adjustments' }[type];
  return get(`SELECT * FROM ${table} WHERE id=?`, id);
}

route('GET', '/api/admin/reviews', { auth: 'admin' }, () => ({
  reviews: all("SELECT * FROM review_requests ORDER BY status='open' DESC, id DESC LIMIT 300").map((q) => ({
    id: q.id, type: q.decision_type, decisionId: q.decision_id, body: q.body, status: q.status, response: q.response, createdAt: q.created_at,
    user: publicUser(userById(q.user_id)), decision: describeDecision(q.decision_type, q.decision_id),
  })),
}));

route('POST', '/api/admin/reviews/:id', { auth: 'admin' }, ({ user, params, body }) => {
  const decision = String(body.decision);
  if (!['uphold', 'overturn'].includes(decision)) fail(400, "decision must be 'uphold' or 'overturn'");
  const response = reasonText(body.response);
  const q = get("SELECT * FROM review_requests WHERE id=? AND status='open'", int(params.id)) || fail(409, 'That request is already closed');
  tx(() => {
    if (decision === 'overturn') {
      const d = describeDecision(q.decision_type, q.decision_id);
      if (q.decision_type === 'ban') {
        if (!d.lifted_at) unbanUser(d.user_id, user.id, response);
      } else if (q.decision_type === 'removal') {
        if (!d.reversed_at) restoreRemoval(d, user.id, response);
      } else if (q.decision_type === 'adjustment') {
        if (!get('SELECT 1 FROM count_adjustments WHERE corrects_id=?', d.id)) {
          run('INSERT INTO count_adjustments(target_type,target_id,affected_user_id,metric,delta,reason,admin_id,corrects_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
            d.target_type, d.target_id, d.affected_user_id, d.metric, -d.delta, `Review overturned: ${response}`, user.id, d.id, now());
          audit({ adminId: user.id, action: 'correct_count', targetType: d.target_type, targetId: d.target_id, oldValue: d.delta, newValue: -d.delta, reason: response });
        }
      } else {
        // Overturning a report outcome reopens the case so it can be decided again.
        run("UPDATE reports SET status='in_review', closed_at=NULL WHERE id=?", d.id);
      }
    }
    const status = decision === 'overturn' ? 'overturned' : 'upheld';
    run('UPDATE review_requests SET status=?, response=?, admin_id=?, closed_at=? WHERE id=?', status, response, user.id, now(), q.id);
    audit({ adminId: user.id, action: 'review_decision', targetType: 'review_request', targetId: q.id, oldValue: 'open', newValue: status, reason: response });
  });
  notify(q.user_id, 'review', `Your review request was ${decision === 'overturn' ? 'overturned in your favour' : 'upheld (decision stands)'}: ${response}`, { link: '#/cases' });
  return { ok: true };
});
