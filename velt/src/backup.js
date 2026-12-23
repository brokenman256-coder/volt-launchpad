import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.js';
import { BACKUP_DIR, MEDIA } from './config.js';
import { setting } from './settings.js';

const KEEP = 30;
const NAME = /^\d{8}T\d{9}Z-[a-z_]+$/;

function mediaFiles(dir = MEDIA, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) mediaFiles(full, out);
    else if (!e.name.endsWith('.part')) out.push({ path: path.relative(MEDIA, full).split(path.sep).join('/'), size: fs.statSync(full).size });
  }
  return out;
}

/** A backup is <name>.db (consistent SQLite copy) plus <name>.manifest.json. */
export function createBackup(label) {
  const stamp = new Date().toISOString().replace(/[-:.]/g, '');
  const name = `${stamp}-${label}`;
  const dbFile = path.join(BACKUP_DIR, `${name}.db`);
  if (fs.existsSync(dbFile)) return name;
  db.prepare('VACUUM INTO ?').run(dbFile);
  fs.writeFileSync(path.join(BACKUP_DIR, `${name}.manifest.json`),
    JSON.stringify({ createdAt: new Date().toISOString(), trigger: label, database: `${name}.db`, media: mediaFiles() }, null, 1));
  for (const old of listBackups().slice(KEEP)) {
    fs.rmSync(path.join(BACKUP_DIR, `${old.name}.db`), { force: true });
    fs.rmSync(path.join(BACKUP_DIR, `${old.name}.manifest.json`), { force: true });
  }
  return name;
}

const pending = new Set();
/** Triggers in the same moment share one backup, taken just after the response, named for all of them. */
export function backupSoon(label) {
  pending.add(label);
  if (pending.size > 1 || scheduled) return;
  scheduled = setTimeout(() => {
    const name = [...pending].join('_');
    pending.clear();
    scheduled = null;
    try {
      createBackup(name);
    } catch (err) {
      console.error('Backup failed:', err.message);
    }
  }, 500);
}
let scheduled = null;

export function listBackups() {
  return fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.db')).map((f) => {
    const name = f.slice(0, -3);
    return { name, size: fs.statSync(path.join(BACKUP_DIR, f)).size };
  }).sort((a, b) => (a.name < b.name ? 1 : -1));
}

export function backupPaths(name) {
  if (!NAME.test(name)) return null;
  const dbFile = path.join(BACKUP_DIR, `${name}.db`);
  return fs.existsSync(dbFile) ? { db: dbFile, manifest: path.join(BACKUP_DIR, `${name}.manifest.json`) } : null;
}

function tarHeader(name, size) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100);
  h.write('0000644\0', 100);
  h.write('0000000\0', 108);
  h.write('0000000\0', 116);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124);
  h.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136);
  h.write('        ', 148);
  h.write('0', 156);
  h.write('ustar\0' + '00', 257);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}

/** Streams a .tar holding the database copy, the manifest and every media file. */
export async function writeFullBackup(name, res) {
  const p = backupPaths(name);
  const manifest = JSON.parse(fs.readFileSync(p.manifest, 'utf8'));
  const files = [['app.db', p.db], ['manifest.json', p.manifest],
    ...manifest.media.map((m) => [`media/${m.path}`, path.join(MEDIA, m.path)])];
  const write = (chunk) => new Promise((ok, no) => {
    if (res.destroyed) return no(new Error('download cancelled'));
    if (res.write(chunk)) return ok();
    const done = () => { res.off('close', done); res.off('drain', done); ok(); };
    res.on('drain', done);
    res.on('close', done);
  });
  for (const [entry, file] of files) {
    if (!fs.existsSync(file)) continue;
    const size = fs.statSync(file).size;
    await write(tarHeader(entry, size));
    for await (const chunk of fs.createReadStream(file, { end: Math.max(0, size - 1) })) await write(chunk);
    if (size % 512) await write(Buffer.alloc(512 - (size % 512)));
  }
  res.end(Buffer.alloc(1024));
}

export function newestBackupAt() {
  const b = listBackups()[0];
  return b ? fs.statSync(path.join(BACKUP_DIR, `${b.name}.db`)).mtimeMs : 0;
}

export function startBackupTimer() {
  const last = newestBackupAt;
  const check = () => {
    if (Date.now() - last() >= setting('backup_interval_hours') * 3600_000) backupSoon('timer');
  };
  check();
  setInterval(check, 5 * 60_000).unref();
}
