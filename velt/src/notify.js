import { run, all, now } from './db.js';
import { push } from './events.js';

export function notify(userId, type, message, { actorId = null, link = null } = {}) {
  if (userId === actorId) return;
  run('INSERT INTO notifications(user_id,type,actor_id,text,link,created_at) VALUES(?,?,?,?,?,?)', userId, type, actorId, message, link, now());
  push(userId, 'notification', { type, text: message, link });
}

export function notifyAdmins(type, message, link) {
  for (const a of all("SELECT id FROM users WHERE role='admin' AND banned_at IS NULL")) notify(a.id, type, message, { link });
}

export function audit({ actor = 'admin', adminId = null, action, targetType = null, targetId = null, oldValue = null, newValue = null, reason = null }) {
  const j = (v) => (v === null || v === undefined ? null : typeof v === 'string' ? v : JSON.stringify(v));
  run('INSERT INTO audit_log(actor,admin_id,action,target_type,target_id,old_value,new_value,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
    actor, adminId, action, targetType, targetId, j(oldValue), j(newValue), j(reason), now());
}
