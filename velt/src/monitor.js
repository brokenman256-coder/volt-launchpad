// The watchman. Every few minutes it checks the site's own health, repairs what is safe to repair,
// and flags suspicious activity for an admin to decide on. It reads real activity; it does not create accounts,
// and it never bans anyone (the security bot's fixed rules are the only automatic ban). It never edits its own code.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, get, all, run, now } from './db.js';
import { ROOT, VIDEO_DIR } from './config.js';
import { setting } from './settings.js';
import { notify } from './notify.js';
import { createBackup, newestBackupAt } from './backup.js';
import { plugins } from './plugins.js';
import { errors, browserErrors, recordError } from './errorlog.js';
import { PORT, HOST } from './config.js';
export { recordError };

// A fingerprint of the program as it was started, to notice files changing underneath it.
function fingerprint() {
  const out = new Map();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(js|mjs|html|css)$/.test(entry.name)) out.set(path.relative(ROOT, full), crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex'));
    }
  };
  for (const dir of ['src', 'public', 'plugins']) if (fs.existsSync(path.join(ROOT, dir))) walk(path.join(ROOT, dir));
  out.set('server.js', crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'server.js'))).digest('hex'));
  return out;
}
const atStart = fingerprint();

/** Chains every audit row to the one before it, so a row edited or removed later is noticed. */
function checkAuditChain() {
  let previous = '', broken = 0;
  for (const row of all('SELECT * FROM audit_log ORDER BY id')) {
    const hash = crypto.createHash('sha256').update(previous + JSON.stringify(row)).digest('hex');
    const stored = get('SELECT hash FROM audit_chain WHERE audit_id=?', row.id)?.hash;
    if (!stored) run('INSERT INTO audit_chain(audit_id,hash) VALUES(?,?)', row.id, hash);
    else if (stored !== hash) broken += 1;
    previous = stored || hash;
  }
  broken += get('SELECT COUNT(*) n FROM audit_chain WHERE audit_id NOT IN (SELECT id FROM audit_log)').n;
  return broken;
}

function health() {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  let integrity = db.prepare('PRAGMA quick_check').get();
  // A damaged index can be rebuilt from the rows without losing anything.
  if (Object.values(integrity)[0] !== 'ok') { db.exec('REINDEX'); integrity = db.prepare('PRAGMA quick_check').get(); }
  add('Database', Object.values(integrity)[0] === 'ok', Object.values(integrity)[0]);
  const negative = get("SELECT COUNT(*) n FROM (SELECT SUM(amount_cents) s FROM ledger GROUP BY user_id, bucket HAVING s<0)").n;
  const locked = get("SELECT COALESCE(SUM(amount_cents),0) n FROM ledger WHERE bucket='locked'").n;
  const waiting = get("SELECT COALESCE(SUM(amount_cents),0) n FROM payouts WHERE status IN ('requested','under_review')").n;
  add('Money', !negative && locked === waiting, negative || locked !== waiting ? 'Balances do not add up. Stop payouts and check the ledger.' : 'Balances add up');
  const missing = all("SELECT id,file FROM videos WHERE status IN ('active','hidden') AND file IS NOT NULL").filter((v) => !fs.existsSync(path.join(VIDEO_DIR, v.file)));
  add('Media files', !missing.length, missing.length ? `Missing for posts ${missing.slice(0, 20).map((v) => v.id).join(', ')}` : 'All present');
  const broken = checkAuditChain();
  add('Audit log', !broken, broken ? `${broken} entries were changed or removed outside Velt` : 'Unchanged');
  const current = fingerprint();
  const changed = [...new Set([...atStart.keys(), ...current.keys()])].filter((f) => atStart.get(f) !== current.get(f));
  add('Program files', !changed.length, changed.length ? `Changed since Velt started: ${changed.slice(0, 10).join(', ')}. If you did not update Velt, treat this as tampering.` : 'Unchanged');
  const bad = plugins.filter((p) => p.error);
  add('Plugins', !bad.length, bad.length ? bad.map((p) => `${p.file}: ${p.error}`).join('; ') : `${plugins.length} loaded`);
  add('Recent errors', !errors.some((e) => e.at > now() - 3600_000), `${errors.filter((e) => e.at > now() - 3600_000).length} in the last hour`);
  return checks;
}

/** Only fixes that cannot lose anything a person made. */
function repair() {
  const done = [];
  const old = now() - 86400_000;
  const stale = all("SELECT id,file FROM videos WHERE status='uploading' AND created_at<?", old);
  for (const v of stale) {
    for (const file of [v.file, ...all('SELECT file FROM post_media WHERE video_id=?', v.id).map((m) => m.file)]) if (file) fs.rmSync(path.join(VIDEO_DIR, file), { force: true });
    run('DELETE FROM post_media WHERE video_id=?', v.id);
    run("UPDATE videos SET status='deleted' WHERE id=?", v.id);
  }
  if (stale.length) done.push(`Cleared ${stale.length} abandoned uploads`);
  const parts = fs.readdirSync(VIDEO_DIR).filter((f) => f.endsWith('.part') && fs.statSync(path.join(VIDEO_DIR, f)).mtimeMs < old);
  parts.forEach((f) => fs.rmSync(path.join(VIDEO_DIR, f), { force: true }));
  if (parts.length) done.push(`Removed ${parts.length} half-written files`);
  const newest = newestBackupAt();
  if (newest && now() - newest > 2 * setting('backup_interval_hours') * 3600_000) { createBackup('monitor'); done.push('Made an overdue backup'); }
  return done;
}

function scan() {
  const since = now() - 86400_000;
  const found = [];
  const flag = (kind, userId, detail) => found.push({ kind, userId, detail });
  for (const r of all(`SELECT signup_ip ip, COUNT(*) n, MAX(id) id FROM users WHERE created_at>? AND signup_ip IS NOT NULL AND is_bot=0
    GROUP BY signup_ip HAVING n>=?`, now() - 7 * 86400_000, setting('mon_accounts_per_ip'))) flag('Many accounts from one network', r.id, `${r.n} accounts signed up from ${r.ip} this week`);
  for (const r of all(`SELECT v.user_id id, w.ip, COUNT(DISTINCT w.user_id) n FROM views w JOIN videos v ON v.id=w.video_id
    WHERE w.created_at>? GROUP BY v.user_id, w.ip HAVING n>=?`, since, setting('mon_accounts_per_ip'))) flag('Possible view farming', r.id, `${r.n} accounts on ${r.ip} viewed this creator in a day`);
  for (const r of all(`SELECT user_id id, body, COUNT(*) n FROM comments WHERE created_at>? GROUP BY user_id, LOWER(body) HAVING n>=?`, since, setting('mon_repeat_comments'))) flag('Copy-paste comments', r.id, `Posted "${r.body.slice(0, 60)}" ${r.n} times in a day`);
  for (const { word } of all('SELECT word FROM watch_words')) {
    const like = `%${word.replace(/[\\%_]/g, '\\$&')}%`;
    for (const r of all("SELECT user_id id, body, 'comment' what FROM comments WHERE deleted_at IS NULL AND created_at>? AND body LIKE ? ESCAPE '\\' UNION ALL SELECT user_id, caption, 'caption' FROM videos WHERE status='active' AND created_at>? AND caption LIKE ? ESCAPE '\\'", since, like, since, like))
      flag('Watched word', r.id, `"${word}" in a ${r.what}: ${r.body.slice(0, 100)}`);
  }
  for (const r of all("SELECT target_user_id id, COUNT(DISTINCT reporter_id) n FROM reports WHERE status IN ('open','in_review') GROUP BY target_user_id HAVING n>=3")) flag('Reported by several people', r.id, `${r.n} different people have open reports`);
  let added = 0;
  const day = new Date(now()).toISOString().slice(0, 10);
  for (const f of found) {
    added += Number(run('INSERT OR IGNORE INTO flags(kind,user_id,detail,day,created_at) VALUES(?,?,?,?,?)', f.kind, f.userId, f.detail, day, now()).changes);
  }
  return added;
}

/** Visits the site the way a browser would. */
async function selfTest() {
  const base = `http://${['0.0.0.0', '::'].includes(HOST) ? '127.0.0.1' : HOST}:${PORT}`;
  const failed = [];
  for (const page of ['/', '/app.js', '/fx.js', '/styles.css', '/api/bootstrap', '/api/feed']) {
    try {
      const r = await fetch(base + page, { signal: AbortSignal.timeout(8000) });
      await r.arrayBuffer();
      if (r.status >= 500 && !(r.status === 503 && setting('maintenance_mode'))) failed.push(`${page} answered ${r.status}`);
    } catch (err) { failed.push(`${page}: ${err.message}`); }
  }
  return failed;
}

let last = null, failures = 0, running = false;
export async function runMonitor() {
  const repairs = repair();
  const added = scan();
  const failed = await selfTest();
  const checks = health();
  checks.push({ name: 'Pages answer', ok: !failed.length, detail: failed.join('; ') || 'All answer' });
  failures = failed.length ? failures + 1 : 0;
  // Under a supervisor (see deploy/ and start.bat) a stuck server is restarted cleanly.
  if (failures >= 3 && process.env.VELT_SUPERVISED) { recordError('monitor', `Restarting after failed self-tests: ${failed.join('; ')}`); process.exit(1); }
  const problems = checks.filter((c) => !c.ok);
  const fresh = problems.filter((c) => !last?.checks.some((x) => !x.ok && x.name === c.name));
  if (added || fresh.length) {
    for (const a of all("SELECT id FROM users WHERE role='admin'")) notify(a.id, 'monitor', `Monitor: ${added} new flags${fresh.length ? `, problem with ${fresh.map((c) => c.name).join(', ')}` : ''}`, { link: '/admin#monitor' });
  }
  last = { at: now(), checks, repairs, added };
  return last;
}
export const lastRun = () => ({ ...(last || { at: null, checks: [], repairs: [], added: 0 }), errors, browserErrors });

export function startMonitor() {
  setInterval(() => {
    if (!last || now() - last.at >= setting('monitor_minutes') * 60_000) {
      if (running) return;
      running = true;
      runMonitor().catch((err) => { recordError('monitor', err); console.error('Monitor failed', err); }).finally(() => { running = false; });
    }
  }, 60_000).unref();
}

export const flags = () => all(`SELECT f.id,f.kind,f.detail,f.user_id AS userId,u.username,f.created_at AS createdAt FROM flags f LEFT JOIN users u ON u.id=f.user_id
  WHERE f.dismissed_at IS NULL ORDER BY f.id DESC LIMIT 200`);
