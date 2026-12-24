// Starts a real server on a throwaway data folder and runs the acceptance checks over HTTP.
// Usage: node test/e2e.js
import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'velt-e2e-'));
const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;

/* A stand-in for Cloudflare Stream so the upload hand-off can be exercised without an account. */
let cfAuth = null;
const mock = http.createServer((req, res) => {
  cfAuth = req.headers.authorization || cfAuth;
  const send = (result) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ success: true, result })); };
  req.resume();
  if (req.url.endsWith('/direct_upload')) return send({ uid: 'mockuid', uploadURL: 'https://upload.example/mockuid' });
  if (req.url.endsWith('/downloads')) return send({ default: { status: 'ready', url: 'https://cdn.example/mockuid/downloads/default.mp4' } });
  if (req.url.includes('/stream/mockuid')) return send({ readyToStream: true, status: { state: 'ready' } });
  send([]);
});
await new Promise((ok) => mock.listen(0, '127.0.0.1', ok));

// A stand-in mail server that keeps what Velt sends.
const mails = [];
const smtp = net.createServer((sock) => {
  let data = null, buffer = '', to = '';
  sock.write('220 test\r\n');
  sock.on('data', (chunk) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\r\n')) >= 0) {
      const line = buffer.slice(0, i); buffer = buffer.slice(i + 2);
      if (data !== null) {
        if (line === '.') { mails.push({ to, body: Buffer.from(data.split('\n\n')[1] || '', 'base64').toString() }); data = null; sock.write('250 ok\r\n'); } else data += `${line}\n`;
      } else if (line.startsWith('AUTH')) sock.write(Buffer.from(line.split(' ')[2], 'base64').toString().endsWith('abcdabcdabcdabcd') ? '235 ok\r\n' : '535 no\r\n');
      else if (line === 'DATA') { data = ''; sock.write('354 go\r\n'); }
      else { if (line.startsWith('RCPT')) to = line.slice(9, -1); sock.write('250 ok\r\n'); }
    }
  });
});
await new Promise((ok) => smtp.listen(0, '127.0.0.1', ok));
const server = spawn(process.execPath, ['server.js'], {
  cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, VELT_DATA: DATA, PORT: String(PORT), HOST: '127.0.0.1', VELT_TRUST_PROXY: '1', VELT_SMTP_TEST_PORT: String(smtp.address().port), VELT_CF_API_BASE: `http://127.0.0.1:${mock.address().port}` },
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });

let passed = 0, failed = 0;
const check = (name, ok, info) => {
  if (ok) { passed++; console.log(`  PASS  ${name}`); } else { failed++; console.log(`  FAIL  ${name}`, info === undefined ? '' : JSON.stringify(info).slice(0, 400)); }
};
const section = (name) => console.log(`\n${name}`);

/** A browser stand-in: keeps its cookie and sends its own IP through the trusted-proxy header. */
function client(ip) {
  let cookie = '';
  const call = async (method, url, body, headers = {}) => {
    const h = { 'X-Velt': '1', ...(ip ? { 'X-Forwarded-For': ip } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers };
    let payload = body;
    if (body !== undefined && !Buffer.isBuffer(body)) { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
    const res = await fetch(BASE + url, { method, headers: h, body: payload });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    const buf = Buffer.from(await res.arrayBuffer());
    let data = null;
    try { data = JSON.parse(buf.toString()); } catch {}
    return { status: res.status, data, buf, headers: res.headers };
  };
  return { call, get: (u, h) => call('GET', u, undefined, h), post: (u, b = {}) => call('POST', u, b), put: (u, b) => call('PUT', u, b), patch: (u, b) => call('PATCH', u, b), del: (u) => call('DELETE', u), cookie: () => cookie };
}

function makeVideo(file, args) {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=180x320:rate=15', ...args, file]);
  return fs.readFileSync(file);
}

/** Smallest well-formed MP4 header with a given length, used when ffmpeg is not installed. */
function syntheticMp4(seconds) {
  const box = (type, ...parts) => { const body = Buffer.concat(parts); const h = Buffer.alloc(8); h.writeUInt32BE(body.length + 8); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]); };
  const u32 = (...n) => { const b = Buffer.alloc(n.length * 4); n.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4)); return b; };
  return Buffer.concat([
    box('ftyp', Buffer.from('isom'), u32(512), Buffer.from('isommp41')),
    box('moov', box('mvhd', u32(0, 0, 0, 1000, seconds * 1000), Buffer.alloc(80)),
      box('trak', box('tkhd', u32(0, 0, 0, 1), Buffer.alloc(68)),
        box('mdia', box('mdhd', u32(0, 0, 0, 1000, seconds * 1000, 0)), box('hdlr', u32(0, 0), Buffer.from('vide'), Buffer.alloc(13))))),
    box('mdat', Buffer.alloc(64)),
  ]);
}

async function upload(c, name, bytes, extra = {}) {
  const made = await c.post('/api/uploads', { caption: extra.caption ?? name, isAi: extra.isAi, size: bytes.length, filename: name });
  if (made.status !== 200) return made;
  return c.put(`/api/uploads/${made.data.id}/file`, bytes);
}

async function main() {
  for (let i = 0; ; i++) {
    try { await fetch(BASE + '/api/bootstrap'); break; } catch { if (i > 80) throw new Error('server did not start\n' + serverLog); await new Promise((ok) => setTimeout(ok, 100)); }
  }
  let video;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'velt-vid-'));
  let ffmpeg = true;
  try { video = makeVideo(path.join(tmp, 'a.mp4'), ['-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p']); } catch { ffmpeg = false; video = syntheticMp4(3); }

  const admin = client(null);                 // local computer
  const anon = client('10.9.9.9');
  const alice = client('10.0.0.1'), bob = client('10.0.0.2'), carol = client('10.0.0.3');
  const reg = (c, username) => c.post('/api/register', { username, password: 'password-123', displayName: username });

  section('1. Setup creates the admin, then a normal user registers');
  check('bootstrap says setup is needed', (await anon.get('/api/bootstrap')).data.needsSetup === true);
  check('setup from another machine is refused', (await anon.post('/api/setup', { username: 'evil', password: 'password-123' })).status === 403);
  check('admin created on first launch', (await admin.post('/api/setup', { username: 'owner', password: 'owner-password-1' })).status === 200);
  check('second setup refused', (await client(null).post('/api/setup', { username: 'owner2', password: 'password-123' })).status === 409);
  check('normal user registers', (await reg(alice, 'alice')).status === 200);
  await reg(bob, 'bob');
  await reg(carol, 'carol');
  const me = (await alice.get('/api/bootstrap')).data.me;
  check('alice is a normal user', me.role === 'user');
  const login = await client('10.0.0.1').post('/api/login', { username: 'alice', password: 'password-123' });
  const setCookie = login.headers.get('set-cookie');
  check('session cookie is HttpOnly and SameSite', /HttpOnly/.test(setCookie) && /SameSite=Strict/.test(setCookie), setCookie);
  const db = new DatabaseSync(path.join(DATA, 'app.db'));
  const q = (sql, ...p) => db.prepare(sql).get(...p);
  check('password stored as scrypt hash', q("SELECT pass_hash h FROM users WHERE username='alice'").h.startsWith('scrypt$'));

  section('2. Upload a small video and see it in the feed');
  const up = await upload(alice, 'clip.mp4', video, { caption: '<img src=x onerror=alert(1)> hello', isAi: true });
  check('upload accepted', up.status === 200, up.data);
  const vid = up.data.id;
  check('no Cloudflare configured: stays local without error', up.data.cloudflare === null);
  let feed = (await anon.get('/api/feed')).data.videos;
  check('video is in the feed with the AI label', feed[0]?.id === vid && feed[0].ai === true, feed);
  check('caption is stored as plain text', feed[0]?.caption.startsWith('<img'));
  const file = await anon.get(`/media/video/${vid}`, { Range: 'bytes=0-9' });
  check('local playback supports range requests', file.status === 206 && file.buf.length === 10);
  check('local copy saved under data/media', fs.existsSync(path.join(DATA, 'media', 'videos', `${vid}.mp4`)));
  check('non-video bytes rejected', (await upload(alice, 'fake.mp4', Buffer.from('this is not a video at all, just text padding'))).status === 415);
  check('wrong file type rejected', (await upload(alice, 'x.exe', video)).status === 415);
  check('oversized upload rejected', (await alice.post('/api/uploads', { size: 101 * 1024 * 1024, filename: 'big.mp4' })).status === 413);
  const long = ffmpeg ? makeVideo(path.join(tmp, 'long.mp4'), ['-t', '200', '-r', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p']) : syntheticMp4(200);
  check('video over 3 minutes rejected', (await upload(alice, 'long.mp4', long)).status === 400);
  if (ffmpeg) {
    const webm = makeVideo(path.join(tmp, 'a.webm'), ['-t', '2', '-c:v', 'libvpx']);
    const mov = makeVideo(path.join(tmp, 'a.mov'), ['-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p']);
    const frag = makeVideo(path.join(tmp, 'f.mp4'), ['-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov']);
    check('webm accepted', (await upload(alice, 'a.webm', webm)).status === 200);
    check('mov accepted', (await upload(alice, 'a.mov', mov)).status === 200);
    check('fragmented mp4 (phone recorder style) accepted', (await upload(alice, 'f.mp4', frag)).status === 200);
  }

  section('3. Like, comment, follow');
  check('bob likes', (await bob.put(`/api/videos/${vid}/reaction`, { kind: 'like' })).data.likes === 1);
  const com = await bob.post(`/api/videos/${vid}/comments`, { body: 'great clip' });
  check('bob comments', com.status === 200 && com.data.comments === 1);
  check('bob follows alice', (await bob.post('/api/users/alice/follow')).data.followers === 1);
  check('a stranger cannot delete the comment', (await carol.del(`/api/comments/${com.data.comment.id}`)).status === 403);
  const c2 = await carol.post(`/api/videos/${vid}/comments`, { body: 'temporary' });
  check('comment owner can delete', (await carol.del(`/api/comments/${c2.data.comment.id}`)).status === 200);
  const notes = (await alice.get('/api/notifications')).data.notifications.map((n) => n.type);
  check('alice is notified of like, comment, follow', ['like', 'comment', 'follow'].every((t) => notes.includes(t)), notes);
  check('search finds people and videos', (await bob.get('/api/search?q=ali')).data.users.length === 1 && (await bob.get('/api/search?q=hello')).data.videos.length === 1);

  section('4. Direct messages');
  const live = new AbortController();
  const stream = await fetch(BASE + '/api/events', { headers: { Cookie: alice.cookie() }, signal: live.signal });
  const reader = stream.body.getReader();
  let pushed = '';
  const pump = (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; pushed += Buffer.from(value); } } catch {} })();
  check('bob sends a message', (await bob.post('/api/chats/alice', { body: 'hey alice' })).status === 200);
  await new Promise((ok) => setTimeout(ok, 200));
  check('message is pushed to alice without reload', pushed.includes('event: message') && pushed.includes('hey alice'));
  live.abort(); await pump;
  const inbox = (await alice.get('/api/chats')).data.chats;
  check('inbox shows latest message and unread 1', inbox[0]?.last.body === 'hey alice' && inbox[0].unread === 1, inbox);
  check('alice reads it', (await alice.get('/api/chats/bob')).data.messages.at(-1).body === 'hey alice');
  check('unread count clears', (await alice.get('/api/chats')).data.chats[0].unread === 0);
  check('third person sees none of it', (await carol.get('/api/chats/bob')).data.messages.length === 0);

  section('5. Tips and ledgers');
  const users = async () => Object.fromEntries((await admin.get('/api/admin/users')).data.users.map((u) => [u.username, u]));
  const ids = Object.fromEntries(Object.values(await users()).map((u) => [u.username, u.id]));
  check('admin credits bob $50 with a reason', (await admin.post(`/api/admin/users/${ids.bob}/wallet`, { direction: 'credit', amount: '50', reason: 'test funds' })).data.available === 5000);
  check('adjustment without a reason refused', (await admin.post(`/api/admin/users/${ids.bob}/wallet`, { direction: 'credit', amount: '1' })).status === 400);
  check('bob tips alice $12.34', (await bob.post('/api/wallet/tip', { to: 'alice', amount: '12.34' })).data.available === 3766);
  const aw = (await alice.get('/api/wallet')).data, bw = (await bob.get('/api/wallet')).data;
  check('receiver ledger +1234', aw.available === 1234 && aw.ledger.some((l) => l.reason === 'tip_received' && l.amount === 1234));
  check('sender ledger -1234', bw.ledger.some((l) => l.reason === 'tip_sent' && l.amount === -1234));
  const rows = q('SELECT COUNT(*) n FROM ledger').n;
  const over = await bob.post('/api/wallet/tip', { to: 'alice', amount: '1000' });
  check('overdraft refused and nothing changes', over.status === 402 && q('SELECT COUNT(*) n FROM ledger').n === rows && (await bob.get('/api/wallet')).data.available === 3766);
  check('negative and float-style amounts refused', (await bob.post('/api/wallet/tip', { to: 'alice', amount: '-5' })).status === 400 && (await bob.post('/api/wallet/tip', { to: 'alice', amount: '1.005' })).status === 400);
  let immutable = false;
  try { db.exec('UPDATE ledger SET amount_cents=999999'); } catch { try { db.exec('DELETE FROM ledger'); } catch { immutable = true; } }
  check('ledger rows cannot be edited or deleted', immutable);

  section('6. USDT payouts');
  await admin.post(`/api/admin/users/${ids.alice}/wallet`, { direction: 'credit', amount: '87.66', reason: 'test funds' });
  const trc = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8', erc = '0x52908400098527886E0F7030069857D2E4169EE7';
  check('bad TRC-20 address refused', (await alice.post('/api/wallet/payout', { amount: '20', network: 'TRC-20', address: erc })).status === 400);
  check('bad ERC-20 address refused', (await alice.post('/api/wallet/payout', { amount: '20', network: 'ERC-20', address: '0x123' })).status === 400);
  check('below minimum refused', (await alice.post('/api/wallet/payout', { amount: '5', network: 'TRC-20', address: trc })).status === 400);
  const p1 = await alice.post('/api/wallet/payout', { amount: '30', network: 'TRC-20', address: trc });
  check('request locks funds', p1.data.available === 7000 && p1.data.locked === 3000, p1.data);
  const p2 = (await alice.post('/api/wallet/payout', { amount: '40', network: 'ERC-20', address: erc })).data;
  check('second request locks more', p2.available === 3000 && p2.locked === 7000, p2);
  check('reject needs a reason', (await admin.post(`/api/admin/payouts/${p1.data.id}/reject`)).status === 400);
  await admin.post(`/api/admin/payouts/${p1.data.id}/reject`, { reason: 'wrong network' });
  let w = (await alice.get('/api/wallet')).data;
  check('rejection refunds and stores the reason', w.available === 6000 && w.locked === 4000 && w.payouts.find((p) => p.id === p1.data.id).reason === 'wrong network', w);
  check('cannot mark sent before approval', (await admin.post(`/api/admin/payouts/${p2.id}/sent`, { txHash: '0x' + 'a'.repeat(64) })).status === 409);
  await admin.post(`/api/admin/payouts/${p2.id}/approve`);
  check('cannot mark sent without a hash', (await admin.post(`/api/admin/payouts/${p2.id}/sent`, {})).status === 400);
  check('cannot mark sent with a junk hash', (await admin.post(`/api/admin/payouts/${p2.id}/sent`, { txHash: 'abc' })).status === 400);
  check('marked sent with a hash', (await admin.post(`/api/admin/payouts/${p2.id}/sent`, { txHash: '0x' + 'a'.repeat(64) })).data.status === 'sent');
  w = (await alice.get('/api/wallet')).data;
  check('locked funds leave the wallet once', w.available === 6000 && w.locked === 0 && w.payouts.find((p) => p.id === p2.id).txHash.startsWith('0xaaa'), w);
  check('a sent payout cannot be rejected', (await admin.post(`/api/admin/payouts/${p2.id}/reject`, { reason: 'x' })).status === 409);

  section('7. Admin controls and the editable bot');
  const dave = client('10.0.0.4');
  await reg(dave, 'dave');
  const davesVideo = (await upload(dave, 'd.mp4', video, { caption: 'daves' })).data.id;
  const daveId = (await users()).dave.id;
  check('admin bans a user', (await admin.post(`/api/admin/users/${daveId}/ban`, { reason: 'test ban' })).status === 200);
  check('banned session is ended', (await dave.get('/api/wallet')).status === 401);
  check('banned user videos are hidden', !(await anon.get('/api/feed')).data.videos.some((v) => v.id === davesVideo) && (await anon.get(`/media/video/${davesVideo}`)).status === 404);
  const back = await dave.post('/api/login', { username: 'dave', password: 'password-123' });
  check('banned login only opens the review screen', back.data.banned === true && (await dave.get('/api/wallet')).status === 403 && (await dave.get('/api/feed')).status === 403 && (await dave.get('/api/cases')).status === 200);
  await admin.post(`/api/admin/users/${daveId}/unban`, {});
  check('admin unbans', (await anon.get('/api/feed')).data.videos.some((v) => v.id === davesVideo));
  check('admin hides a video', (await admin.post(`/api/admin/videos/${davesVideo}/hide`, { reason: 'test hide' })).status === 200 && !(await anon.get('/api/feed')).data.videos.some((v) => v.id === davesVideo));
  await admin.post(`/api/admin/videos/${davesVideo}/restore`);
  await admin.post(`/api/admin/videos/${vid}/feature`, { featured: true });
  check('featured video leads the feed', (await anon.get('/api/feed')).data.videos[0].id === vid);
  const botEdit = await admin.put('/api/bot', { displayName: 'Velt Helper', bio: 'here to help', enabled: true, replies: [{ keyword: 'price', response: 'Velt is free to use.' }] });
  check('admin edits the bot', botEdit.data.bot.displayName === 'Velt Helper', botEdit.data);
  await carol.post(`/api/chats/${botEdit.data.bot.username}`, { body: 'what is the PRICE?' });
  check('bot answers a keyword', (await carol.get(`/api/chats/${botEdit.data.bot.username}`)).data.messages.at(-1).body === 'Velt is free to use.');
  check('bot renames a user on admin order', (await admin.post('/api/bot/order', { username: 'carol', newUsername: 'caroline' })).data.user?.username === 'caroline');
  const audit = (await admin.get('/api/admin/audit')).data.entries;
  const has = (action) => audit.some((a) => a.action === action && a.admin === 'owner');
  check('audit log has ban, hide, bot edit, bot rename with the ordering admin', ['ban_user', 'hide_video', 'bot_edit', 'bot_profile_change'].every(has), audit.map((a) => a.action));
  const rename = audit.find((a) => a.action === 'bot_profile_change');
  check('audit keeps old and new values', rename.oldValue.includes('carol') && rename.newValue.includes('caroline') && rename.actor === 'bot', rename);

  section('8. Backups and git');
  await admin.post('/api/admin/backups');
  await new Promise((ok) => setTimeout(ok, 800));
  const files = fs.readdirSync(path.join(DATA, 'backups'));
  check('backup database and manifest exist', files.some((f) => f.endsWith('.db')) && files.some((f) => f.endsWith('.manifest.json')), files);
  check('payout, ban and bot changes each triggered a backup', ['payout', 'ban', 'bot'].every((t) => files.some((f) => new RegExp(`Z-([a-z]+_)*${t}[_.]`).test(f))), files);
  const list = (await admin.get('/api/admin/backups')).data.backups;
  const tar = await admin.get(`/api/admin/backups/${list[0].name}?type=full`);
  fs.writeFileSync(path.join(tmp, 'full.tar'), tar.buf);
  let listing = '';
  try { listing = execFileSync('tar', ['-tf', path.join(tmp, 'full.tar')]).toString(); } catch {}
  check('full download is a tar with database and media', listing.includes('app.db') && listing.includes(`media/videos/${vid}.mp4`), listing);
  check('at most 30 backups are kept', await (async () => { for (let i = 0; i < 33; i++) await admin.post('/api/admin/backups'); return (await admin.get('/api/admin/backups')).data.backups.length <= 30; })());
  const git = (...a) => { try { return execFileSync('git', a, { cwd: ROOT }).toString(); } catch { return null; } };
  if (git('rev-parse', '--git-dir') !== null) {
    check('data/ is gitignored', git('check-ignore', 'data/app.db') !== null);
    check('nothing under data/ is tracked', git('ls-files', 'data') === '');
  }

  section('9. Non-admins get 403 on admin and bot routes');
  const routes = [['GET', '/admin'], ['GET', '/api/admin/overview'], ['GET', '/api/admin/users'], ['POST', '/api/admin/adjust'], ['GET', '/api/admin/backups'], ['PUT', '/api/admin/settings'],
    ['GET', '/api/admin/nope'], ['GET', '/api/bot'], ['PUT', '/api/bot'], ['POST', '/api/bot/order'], ['PUT', '/api/bot/avatar/alice']];
  for (const [who, c] of [['user', bob], ['anonymous', anon]]) {
    const got = [];
    for (const [m, u] of routes) got.push((await c.call(m, u, m === 'GET' ? undefined : {})).status);
    check(`${who}: all ${routes.length} routes answer 403`, got.every((s) => s === 403), got);
  }
  check('admin can open the dashboard', (await admin.get('/admin')).status === 200);
  check('cross-site POST refused', (await bob.call('POST', '/api/wallet/tip', { to: 'alice', amount: '1' }, { 'X-Velt': '0' })).status === 403);
  check('POST without a session refused', (await anon.put(`/api/videos/${vid}/reaction`, { kind: 'like' })).status === 401);
  check('user cannot read another studio', (await bob.get(`/api/studio?userId=${ids.alice}`)).status === 403);

  section('10. One like per user; client counts are ignored');
  await bob.put(`/api/videos/${vid}/reaction`, { kind: 'like' });
  const twice = await bob.put(`/api/videos/${vid}/reaction`, { kind: 'like', likes: 10000, likeCount: 10000 });
  check('second like keeps the count at 1', twice.data.likes === 1, twice.data);
  await bob.post(`/api/videos/${vid}/view`, { views: 10000 });
  await bob.patch('/api/profile', { followers: 10000, followerCount: 10000 });
  const card = (await anon.get(`/api/videos/${vid}`)).data.video;
  check('stored counts unaffected by 10000 in the body', card.likes === 1 && card.views === 1 && (await anon.get('/api/users/alice')).data.followers === 1, card);
  check('switch to dislike', (await bob.put(`/api/videos/${vid}/reaction`, { kind: 'dislike' })).data.dislikes === 1 && (await anon.get(`/api/videos/${vid}`)).data.video.likes === 0);
  check('remove reaction', (await bob.put(`/api/videos/${vid}/reaction`, { kind: null })).data.dislikes === 0);
  await bob.put(`/api/videos/${vid}/reaction`, { kind: 'like' });
  await admin.post('/api/admin/adjust', { targetType: 'video', targetId: vid, metric: 'likes', delta: 5, reason: 'test adjustment' });
  check('admin adjustment is its own row and recomputes the count', (await anon.get(`/api/videos/${vid}`)).data.video.likes === 6 && q('SELECT COUNT(*) n FROM count_adjustments').n === 1);
  check('adjustment needs a reason', (await admin.post('/api/admin/adjust', { targetType: 'video', targetId: vid, metric: 'likes', delta: 5 })).status === 400);
  const adj = (await alice.get('/api/cases')).data.adjustments[0];
  await alice.post('/api/review-requests', { type: 'adjustment', id: adj.id, body: 'these likes were not mine to have' });
  const adjReview = (await admin.get('/api/admin/reviews')).data.reviews.find((r) => r.type === 'adjustment');
  await admin.post(`/api/admin/reviews/${adjReview.id}`, { decision: 'overturn', response: 'reverted' });
  check('overturning a count change writes a correcting row', (await anon.get(`/api/videos/${vid}`)).data.video.likes === 1 && q('SELECT COUNT(*) n FROM count_adjustments').n === 2);

  section('11. Security bot');
  const targets = [];
  for (let i = 0; i < 10; i++) {
    const t = client(`10.1.0.${i}`);
    await reg(t, `target${i}`);
    targets.push(`target${i}`);
  }
  // Age the targets so this exercises the burst rule rather than the new-account ring rule.
  db.exec("UPDATE users SET created_at=created_at-172800000 WHERE username LIKE 'target%'");
  const spammer = client('10.2.0.1');
  await reg(spammer, 'spammer');
  const spamVideo = (await upload(spammer, 's.mp4', video)).data.id;
  const statuses = [];
  for (const t of targets) statuses.push((await spammer.post(`/api/users/${t}/follow`)).status);
  check('burst of follows from a new account is cut off', statuses.slice(0, 8).every((s) => s === 200) && statuses[8] === 403, statuses);
  const spamRow = (await users()).spammer;
  check('account is banned immediately', spamRow.banned === true);
  check('its session is ended', (await spammer.get('/api/wallet')).status === 401);
  check('its videos are hidden', (await anon.get(`/api/videos/${spamVideo}`)).status === 404);
  check('its follows stop counting', (await anon.get('/api/users/target0')).data.followers === 0);
  const sec = (await admin.get('/api/admin/security')).data.events.find((e) => e.username === 'spammer');
  check('security log shows the rule', sec?.rule === 'new_account_burst', sec);
  check('admin is notified', (await admin.get('/api/notifications')).data.notifications.some((n) => n.type === 'security' && n.text.includes('spammer')));
  await spammer.post('/api/login', { username: 'spammer', password: 'password-123' });
  check('banned user cannot unban themself', (await spammer.post(`/api/admin/users/${spamRow.id}/unban`)).status === 403);
  check('another user cannot unban', (await bob.post(`/api/admin/users/${spamRow.id}/unban`)).status === 403);
  check('admin can unban', (await admin.post(`/api/admin/users/${spamRow.id}/unban`)).status === 200 && (await users()).spammer.banned === false);

  const sign = [];
  for (let i = 0; i < 4; i++) sign.push((await reg(client('10.3.0.1'), `farm${i}`)).status);
  check('4th signup from one IP is banned', sign.join() === '200,200,200,403' && (await users()).farm3.banned && !(await users()).farm0.banned, sign);
  const victim = client('10.4.0.1');
  await reg(victim, 'victim');
  for (let i = 0; i < 5; i++) await client('10.4.0.2').post('/api/login', { username: 'victim', password: 'wrong-password' });
  check('5 failed logins lock the account', (await users()).victim.banned);
  for (let i = 0; i < 6; i++) await client('10.4.0.3').post('/api/login', { username: 'owner', password: 'wrong-password' });
  check('failed logins never ban an admin', (await admin.get('/api/admin/overview')).status === 200 && (await users()).owner.banned === false);
  for (let i = 0; i < 5; i++) await reg(client(`10.5.0.${i}`), `ring${i}`);
  const ringer = client('10.5.1.1');
  await reg(ringer, 'ringer');
  const ring = [];
  for (let i = 0; i < 5; i++) ring.push((await ringer.post(`/api/users/ring${i}/follow`)).status);
  check('ring of brand-new accounts trips the bot', ring[4] === 403 && (await admin.get('/api/admin/security')).data.events.some((e) => e.rule === 'new_account_ring'), ring);
  await admin.put('/api/admin/settings', { sec_like_max: 2 });
  await reg(client('10.6.0.1'), 'fast');
  db.exec("UPDATE users SET created_at=created_at-172800000 WHERE username='fast'");
  const fast = client('10.6.0.1');
  await fast.post('/api/login', { username: 'fast', password: 'password-123' });
  const flips = [];
  for (let i = 0; i < 3; i++) { flips.push((await fast.put(`/api/videos/${vid}/reaction`, { kind: 'like' })).status); await fast.put(`/api/videos/${vid}/reaction`, { kind: null }); }
  check('too many likes in a window bans, using the edited limit', flips.join() === '200,200,403', flips);
  await admin.put('/api/admin/settings', { sec_like_max: 30 });
  let limited = 0;
  for (let i = 0; i < 14; i++) limited = (await bob.post(`/api/videos/${vid}/comments`, { body: `spam ${i}` })).status;
  check('comment rate limit answers 429', limited === 429, limited);

  section('12. Reports and review requests');
  const rep = await bob.post('/api/reports', { targetType: 'video', targetId: vid, reason: 'spam', note: 'looks like spam' });
  check('report gets a case number and open status', /^VLT-\d{6}$/.test(rep.data.caseNo) && rep.data.status === 'open', rep.data);
  const caseId = (await admin.get('/api/admin/reports')).data.reports[0].id;
  await admin.get(`/api/admin/reports/${caseId}`);
  check('opening the case moves it to in review', (await bob.get('/api/cases')).data.reports[0].status === 'in_review');
  check('closing needs a reason', (await admin.post(`/api/admin/reports/${caseId}/close`, { action: 'dismiss' })).status === 400);
  await admin.post(`/api/admin/reports/${caseId}/close`, { action: 'dismiss', reason: 'not spam' });
  const closed = (await bob.get('/api/cases')).data.reports[0];
  check('reporter sees the result and can request review', closed.status === 'dismissed' && closed.resolution === 'not spam' && closed.canRequestReview, closed);
  check('reporter requests review', (await bob.post('/api/review-requests', { type: 'report', id: caseId, body: 'please look again' })).status === 200);
  check('only one open request per decision', (await bob.post('/api/review-requests', { type: 'report', id: caseId, body: 'and again' })).status === 409);
  check('appeal is in the admin queue', (await admin.get('/api/admin/reviews')).data.reviews.some((r) => r.type === 'report' && r.status === 'open' && r.body === 'please look again'));
  check('nobody else can appeal it', (await alice.post('/api/review-requests', { type: 'report', id: caseId, body: 'not mine' })).status === 404);
  const rq = (await admin.get('/api/admin/reviews')).data.reviews.find((r) => r.status === 'open');
  await admin.post(`/api/admin/reviews/${rq.id}`, { decision: 'overturn', response: 'looking again' });
  await admin.post(`/api/admin/reports/${caseId}/close`, { action: 'remove', reason: 'on second look, spam' });
  check('removing via report hides the video', (await anon.get(`/api/videos/${vid}`)).status === 404);
  const removal = (await alice.get('/api/cases')).data.removals.find((r) => r.targetType === 'video' && !r.reversedAt);
  await alice.post('/api/review-requests', { type: 'removal', id: removal.id, body: 'it is my own work' });
  const rr = (await admin.get('/api/admin/reviews')).data.reviews.find((r) => r.status === 'open');
  await admin.post(`/api/admin/reviews/${rr.id}`, { decision: 'overturn', response: 'restored' });
  check('overturning a removal restores the video', (await anon.get(`/api/videos/${vid}`)).status === 200);
  const farm = client('10.3.0.1');
  await farm.post('/api/login', { username: 'farm3', password: 'password-123' });
  const ban = (await farm.get('/api/cases')).data.bans[0];
  check('banned user can file a review', (await farm.post('/api/review-requests', { type: 'ban', id: ban.id, body: 'I share this network' })).status === 200);
  const br = (await admin.get('/api/admin/reviews')).data.reviews.find((r) => r.status === 'open');
  await admin.post(`/api/admin/reviews/${br.id}`, { decision: 'overturn', response: 'unbanned' });
  check('overturning a ban unbans', (await users()).farm3.banned === false);
  check('user is notified of the decision', (await alice.get('/api/notifications')).data.notifications.some((n) => n.type === 'review'));

  section('13. Studio graphs come from stored events');
  const eve = client('10.7.0.1');
  await reg(eve, 'eve');
  const eveVideo = (await upload(eve, 'e.mp4', video)).data.id;
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const before = (await eve.get('/api/studio?range=7')).data;
  check('flat when nothing happened', before.days.length === 7 && Object.values(before.series).every((s) => s.every((n) => n === 0)), before.series);
  await admin.put('/api/admin/settings', { earn_rate_cents_per_1000: 100000 });
  await alice.post('/api/users/eve/follow');
  await alice.put(`/api/videos/${eveVideo}/reaction`, { kind: 'like' });
  await alice.post(`/api/videos/${eveVideo}/view`);
  await alice.post(`/api/videos/${eveVideo}/view`);
  await eve.post(`/api/videos/${eveVideo}/view`);
  const after = (await eve.get('/api/studio?range=7')).data;
  check('follow, like, view show today', after.series.followers[6] === 1 && after.series.likes[6] === 1 && after.series.views[6] === 1, after.series);
  check('views count once per user per day, never your own', sum(after.series.views) === 1 && after.totals.views === 1);
  const earned = (await eve.get('/api/wallet')).data.ledger.filter((l) => l.reason === 'view_earnings').reduce((n, l) => n + l.amount, 0);
  check('earnings graph matches the ledger', earned === 100 && sum(after.series.earnings) === 100 && after.totals.earnings === 100, { earned, graph: after.series.earnings });
  check('other days stay zero', Object.values(after.series).every((s) => s.slice(0, 6).every((n) => n === 0)));
  check('28 and 90 day ranges', (await eve.get('/api/studio?range=28')).data.days.length === 28 && (await eve.get('/api/studio?range=90')).data.days.length === 90);
  check('admin can open any studio', (await admin.get(`/api/studio?userId=${(await users()).eve.id}`)).data.totals.views === 1);

  section('Extra: block, maintenance, Cloudflare hand-off');
  await eve.post('/api/users/alice/block');
  check('blocked user cannot follow or message', (await alice.post('/api/users/eve/follow')).status !== 200 && (await alice.post('/api/chats/eve', { body: 'hi' })).status === 403);
  await admin.put('/api/admin/settings', { maintenance_mode: 1 });
  check('maintenance mode blocks users, not the admin', (await eve.get('/api/feed')).status === 503 && (await admin.get('/api/feed')).status === 200);
  await admin.put('/api/admin/settings', { maintenance_mode: 0 });
  const cf = await admin.put('/api/admin/cloudflare', { accountId: 'acct123', streamToken: 'secret-token' });
  check('token saved in data/, never sent back', cf.data.mode === 'stream' && !JSON.stringify(cf.data).includes('secret-token') && fs.existsSync(path.join(DATA, 'cloudflare.json')));
  const cup = await upload(eve, 'cf.mp4', video);
  check('server hands the browser a one-time upload URL only', cup.data.cloudflare?.url === 'https://upload.example/mockuid' && !JSON.stringify(cup.data).includes('secret-token') && cfAuth === 'Bearer secret-token', cup.data);
  await eve.post(`/api/videos/${cup.data.id}/cloudflare-complete`);
  const played = (await eve.get(`/api/videos/${cup.data.id}`)).data.video;
  check('playback switches to Cloudflare, local kept as fallback', played.src.startsWith('https://cdn.example/') && played.fallbackSrc === `/media/video/${cup.data.id}`, played);
  await admin.put('/api/admin/cloudflare', { accountId: 'acct123', clear: ['streamToken'], r2AccessKeyId: 'AK', r2SecretAccessKey: 'SK', r2Bucket: 'velt' });
  const r2 = await upload(eve, 'r2.mp4', video);
  check('R2 gives a presigned PUT URL without the secret', r2.data.cloudflare?.kind === 'r2' && r2.data.cloudflare.url.includes('X-Amz-Signature=') && !r2.data.cloudflare.url.includes('SK&'), r2.data);
  const { presign } = await import('../src/cloudflare.js');
  // Published AWS SigV4 query-signing example.
  const signed = presign({ method: 'GET', host: 'examplebucket.s3.amazonaws.com', pathname: '/test.txt', accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1', expires: 86400, date: new Date('2013-05-24T00:00:00Z') });
  check('presigner matches the AWS reference signature', signed.endsWith('X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404'), signed);
  section('Posts, stories and social features');
  await admin.put('/api/admin/settings', { rl_upload: 100 });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const nina = client('10.8.0.1'), omar = client('10.8.0.2'), pia = client('10.8.0.3');
  await reg(nina, 'nina'); await reg(omar, 'omar'); await reg(pia, 'pia');
  const post = await nina.post('/api/uploads', { kind: 'photo', caption: 'sunset #Beach with @omar', size: png.length * 2, filename: 'a.jpg' });
  const pid = post.data.id;
  check('publish needs a photo', (await nina.post(`/api/uploads/${pid}/publish`)).status === 400);
  await nina.put(`/api/uploads/${pid}/photo`, png);
  check('second carousel photo accepted', (await nina.put(`/api/uploads/${pid}/photo`, png)).data.count === 2);
  check('non-image refused as a photo', (await nina.put(`/api/uploads/${pid}/photo`, video)).status === 415);
  await nina.post(`/api/uploads/${pid}/publish`);
  const photo = (await omar.get(`/api/videos/${pid}`)).data.video;
  check('photo post has two images', photo.kind === 'photo' && photo.images.length === 2 && (await omar.get(photo.images[1])).headers.get('content-type') === 'image/png', photo);
  check('mention notifies', (await omar.get('/api/notifications')).data.notifications.some((n) => n.type === 'mention'));
  check('hashtag page finds it, exact tag only', (await omar.get('/api/tags/beach')).data.posts[0]?.id === pid && (await omar.get('/api/tags/bea')).data.posts.length === 0);
  check('photos stay out of reels but show on home and explore', !(await omar.get('/api/feed')).data.videos.some((v) => v.id === pid)
    && (await omar.get('/api/home')).data.posts.some((v) => v.id === pid) && (await omar.get('/api/explore')).data.posts.some((v) => v.id === pid));
  await omar.post(`/api/videos/${pid}/view`);
  check('photo views earn nothing', (await nina.get('/api/wallet')).data.ledger.length === 0);
  check('owner edits caption, others cannot', (await nina.patch(`/api/videos/${pid}`, { caption: 'new #beach' })).data.caption === 'new #beach' && (await omar.patch(`/api/videos/${pid}`, { caption: 'x' })).status === 404);
  await omar.put(`/api/videos/${pid}/save`, { saved: true });
  check('saved posts are private to the saver', (await omar.get('/api/saved')).data.posts[0]?.id === pid && (await nina.get('/api/saved')).data.posts.length === 0);

  const root = (await omar.post(`/api/videos/${pid}/comments`, { body: 'lovely' })).data.comment;
  const reply = (await nina.post(`/api/videos/${pid}/comments`, { body: 'thanks', parentId: root.id })).data.comment;
  check('replies thread under the comment', reply.parentId === root.id);
  const liked = await pia.put(`/api/comments/${root.id}/like`, { liked: true, likes: 500 });
  check('comment like counts once', liked.data.likes === 1 && (await pia.put(`/api/comments/${root.id}/like`, { liked: true })).data.likes === 1);
  await omar.del(`/api/comments/${root.id}`);
  check('deleting a comment takes its replies', (await nina.get(`/api/videos/${pid}/comments`)).data.comments.length === 0 && (await nina.get(`/api/videos/${pid}`)).data.video.comments === 0);

  await nina.patch('/api/profile', { private: true });
  const locked = (await pia.get('/api/users/nina')).data;
  check('private account hides posts from strangers', locked.locked && locked.videos.length === 0 && (await pia.get(`/api/videos/${pid}`)).status === 404 && (await pia.get(photo.images[0])).status === 404);
  check('private posts stay out of explore, tags and search', !(await pia.get('/api/explore')).data.posts.some((v) => v.id === pid)
    && (await pia.get('/api/tags/beach')).data.posts.length === 0 && (await pia.get('/api/search?q=beach')).data.videos.length === 0);
  const asked = await omar.post('/api/users/nina/follow');
  check('follow becomes a request', asked.data.requested === true && asked.data.following === false && (await omar.get(`/api/videos/${pid}`)).status === 404);
  check('only the owner can confirm it', (await pia.post('/api/follow-requests/omar', { accept: true })).status === 404);
  await nina.post('/api/follow-requests/omar', { accept: true });
  check('approved follower sees the posts', (await omar.get(`/api/videos/${pid}`)).status === 200 && (await nina.get('/api/users/nina/followers')).data.users[0].username === 'omar');
  check('follower lists of private accounts are hidden', (await pia.get('/api/users/nina/followers')).status === 403);

  const st = (await nina.post('/api/uploads', { kind: 'story', size: png.length, filename: 's.png' })).data.id;
  check('story uploads', (await nina.put(`/api/uploads/${st}/file`, png)).status === 200);
  check('followers see the story tray, strangers do not', (await omar.get('/api/stories')).data.tray.some((t) => t.user.username === 'nina' && t.unseen)
    && (await pia.get('/api/stories/nina')).status === 404 && (await pia.get(`/media/video/${st}`)).status === 404);
  check('stories are not posts', !(await omar.get('/api/home')).data.posts.some((v) => v.id === st) && (await omar.get('/api/users/nina')).data.posts === 1
    && (await omar.put(`/api/videos/${st}/reaction`, { kind: 'like' })).status === 403);
  await omar.post(`/api/stories/${st}/seen`);
  check('only the owner sees who watched', (await nina.get(`/api/stories/${st}/viewers`)).data.users[0]?.username === 'omar' && (await omar.get(`/api/stories/${st}/viewers`)).status === 403);
  await omar.post('/api/chats/pia', { videoId: pid, body: '' });
  check('sharing a private post does not leak it', (await pia.get('/api/chats/omar')).data.messages.at(-1).post.unavailable === true);
  await omar.post('/api/chats/nina', { videoId: st, body: 'nice story' });
  check('story reply arrives as a message', (await nina.get('/api/chats/omar')).data.messages.at(-1).post.id === st);
  check('story can be reported', (await omar.post('/api/reports', { targetType: 'video', targetId: st, reason: 'other' })).status === 200);
  db.prepare('UPDATE videos SET expires_at=1 WHERE id=?').run(st);
  check('story disappears after 24 hours', (await omar.get('/api/stories')).data.tray.every((t) => t.user.username !== 'nina') && (await omar.get(`/media/video/${st}`)).status === 404);
  await nina.patch('/api/profile', { private: false });
  check('suggestions skip people already followed', (await omar.get('/api/suggestions')).data.users.every((u) => !['nina', 'omar'].includes(u.username)));

  section('Twists: locked posts, time capsules, moment comments, moods');
  const rita = client('10.9.0.1'), sam = client('10.9.0.2');
  await reg(rita, 'rita'); await reg(sam, 'sam');
  const lockedId = (await upload(rita, 'l.mp4', video)).data.id; // free post for moments and moods
  const paidMade = await rita.post('/api/uploads', { kind: 'video', size: video.length, filename: 'p.mp4', price: '3.50' });
  const paid = paidMade.data.id;
  const paidUp = await rita.put(`/api/uploads/${paid}/file`, video);
  check('locked posts are never copied to Cloudflare', paidUp.data.cloudflare === null, paidUp.data);
  const teaser = (await sam.get(`/api/videos/${paid}`)).data.video;
  check('locked post shows a teaser with no media address', teaser.lock === 'price' && teaser.src === null && teaser.fallbackSrc === null && teaser.price === 350, teaser);
  check('its file, comments and likes are closed too', (await sam.get(`/media/video/${paid}`)).status === 403 && (await anon.get(`/media/video/${paid}`)).status === 403
    && (await sam.get(`/api/videos/${paid}/comments`)).status === 403 && (await sam.put(`/api/videos/${paid}/reaction`, { kind: 'like' })).status === 403);
  await sam.post(`/api/videos/${paid}/view`);
  check('a locked teaser earns no view', (await rita.get(`/api/videos/${paid}`)).data.video.views === 0);
  check('cannot unlock without money, and no rows are written', (await sam.post(`/api/videos/${paid}/unlock`)).status === 402 && (await sam.get('/api/wallet')).data.ledger.length === 0);
  await admin.post(`/api/admin/users/${(await users()).sam.id}/wallet`, { direction: 'credit', amount: '10', reason: 'test' });
  const bought = await sam.post(`/api/videos/${paid}/unlock`, { price: 0 });
  check('unlock charges the real price', bought.data.available === 650 && bought.data.video.lock === null, bought.data);
  check('creator is credited', (await rita.get('/api/wallet')).data.ledger.some((l) => l.reason === 'unlock_earned' && l.amount === 350));
  check('buyer can now watch', (await sam.get(`/media/video/${paid}`)).status === 200);
  check('no double charge', (await sam.post(`/api/videos/${paid}/unlock`)).status === 409 && (await sam.get('/api/wallet')).data.available === 650);

  const cap = (await rita.post('/api/uploads', { kind: 'video', size: video.length, filename: 'c.mp4', opensAt: Date.now() + 3600_000 })).data.id;
  await rita.put(`/api/uploads/${cap}/file`, video);
  check('time capsule is sealed, even for money', (await sam.get(`/media/video/${cap}`)).status === 403 && (await sam.post(`/api/videos/${cap}/unlock`)).status === 409);
  check('owner can see their own capsule', (await rita.get(`/media/video/${cap}`)).status === 200);
  db.prepare('UPDATE videos SET opens_at=1 WHERE id=?').run(cap);
  check('capsule opens on time', (await sam.get(`/media/video/${cap}`)).status === 200);

  check('moment comment keeps its time', (await sam.post(`/api/videos/${lockedId}/comments`, { body: 'here!', atMs: 1500 })).data.comment.atMs === 1500);
  check('a moment past the end is refused', (await sam.post(`/api/videos/${lockedId}/comments`, { body: 'x', atMs: 999999 })).status === 400);
  const moody = (await sam.put(`/api/videos/${lockedId}/reaction`, { kind: 'like', mood: 'fire' })).data;
  const changed = (await sam.put(`/api/videos/${lockedId}/reaction`, { kind: 'like', mood: 'lol' })).data;
  check('mood rides on the one like', moody.likes === 1 && changed.likes === 1 && changed.moods.lol === 1 && !changed.moods.fire, changed);

  section('For You: learns from activity, stays private, can be reset');
  const chef = client('10.8.0.1'), biker = client('10.8.0.2'), fan = client('10.8.0.3');
  await reg(chef, 'chef'); await reg(biker, 'biker'); await reg(fan, 'fan');
  const makeVideo = async (who, caption, extra = {}) => {
    const id = (await who.post('/api/uploads', { kind: 'video', size: video.length, filename: 'v.mp4', caption, ...extra })).data.id;
    await who.put(`/api/uploads/${id}/file`, video);
    return id;
  };
  const cook1 = await makeVideo(chef, 'Pasta night #cooking'), cook2 = await makeVideo(chef, 'Soup #cooking');
  const bike = await makeVideo(biker, 'Downhill #bikes'), bikeNew = await makeVideo(biker, 'Trail #bikes');
  const order = async () => (await fan.get('/api/feed')).data.videos.map((v) => v.id);
  await fan.put(`/api/videos/${cook1}/reaction`, { kind: 'like' });
  await fan.post(`/api/videos/${bike}/watch`, { ratio: 0.05 });
  const mine = (await fan.get('/api/feed')).data.videos;
  check('more of what you liked comes first, with the reason', mine[0].id === cook2 && /cooking|creator|liked/i.test(mine[0].why), mine.slice(0, 3).map((v) => [v.id, v.why]));
  check('what you already saw moves back', (await order()).indexOf(cook1) !== 0);
  check('another person is not affected', (await biker.get('/api/feed')).data.videos[0].id !== cook2);
  const seenNext = (await fan.get(`/api/feed?seen=${cook2}`)).data.videos.map((v) => v.id);
  check('next page never repeats what is shown', !seenNext.includes(cook2), seenNext);
  const learned = (await fan.get('/api/interests')).data;
  check('interests page shows what was learned', learned.topics.some((t) => t.name === '#cooking') && learned.creators[0]?.username === 'chef', learned);
  await fan.put(`/api/videos/${cook2}/not-interested`, {});
  check('"not interested" removes the post', !(await order()).includes(cook2));
  check('watch reports never change view counts', (await biker.get(`/api/videos/${bike}`)).data.video.views === 0);
  await fan.del('/api/interests');
  check('reset forgets it', (await fan.get('/api/interests')).data.topics.length === 0 && (await order()).includes(cook2));
  await fan.patch('/api/interests', { personalize: false });
  const plain = (await fan.get('/api/feed')).data.videos.map((v) => v.id);
  check('switched off: newest first', plain[0] === bikeNew && plain.indexOf(bikeNew) < plain.indexOf(cook1), plain.slice(0, 3));
  check('following tab holds only followed people', (await fan.get('/api/home?tab=following')).data.posts.every((p) => p.following || p.mine));
  check('trending counts tags', (await fan.get('/api/trends')).data.tags.some((t) => t.tag === 'cooking' && t.posts === 2));

  section('Polls');
  check('a poll needs 2 to 4 choices', (await chef.post('/api/uploads', { kind: 'video', size: 10, filename: 'v.mp4', poll: ['only one'] })).status === 400);
  const pollId = await makeVideo(chef, 'Which? #cooking', { poll: ['Salt', 'Pepper'] });
  check('results are hidden before voting', (await fan.get(`/api/videos/${pollId}`)).data.video.poll.options.every((o) => o.votes === null));
  await fan.put(`/api/videos/${pollId}/vote`, { choice: 0 });
  const voted = (await fan.put(`/api/videos/${pollId}/vote`, { choice: 1, votes: 500 })).data.poll;
  check('one vote per person, counted from rows', voted.options[0].votes === 0 && voted.options[1].votes === 1 && voted.mine === 1, voted);
  check('bad choice refused', (await fan.put(`/api/videos/${pollId}/vote`, { choice: 7 })).status === 400);
  check('artwork is served', (await anon.get('/art/hero.svg')).status === 200);

  section('Ads: run, counted honestly, controlled by the admin only');
  const picture = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(40)]);
  const ann = client('10.7.0.1'), ben = client('10.7.0.2');
  await reg(ann, 'ann'); await reg(ben, 'ben');
  check('a normal user cannot reach ad management', (await ann.get('/api/admin/ads')).status === 403 && (await ann.post('/api/admin/ads', { name: 'x' })).status === 403);
  const bad = await admin.post('/api/admin/ads', { name: 'n', advertiser: 'a', headline: 'h', link: 'javascript:alert(1)', placements: ['home'] });
  check('a script link is refused', bad.status === 400, bad.data);
  const adId = (await admin.post('/api/admin/ads', { name: 'Shoes', advertiser: 'Shoe Co', headline: 'Run far', link: 'https://example.com', placements: ['home'], maxViews: 2 })).data.id;
  check('cannot start without a picture', (await admin.patch(`/api/admin/ads/${adId}`, { status: 'active' })).status === 409);
  check('wrong file type refused', (await admin.put(`/api/admin/ads/${adId}/file`, Buffer.from('<html>not a picture at all, sorry</html>'))).status === 415);
  await admin.put(`/api/admin/ads/${adId}/file`, picture);
  check('a paused ad is invisible', (await ann.get('/api/ads?placement=home')).data.ads.length === 0 && (await ann.get(`/media/ad/${adId}`)).status === 404);
  await admin.patch(`/api/admin/ads/${adId}`, { status: 'active' });
  check('a running ad is served where placed', (await ann.get('/api/ads?placement=home')).data.ads[0]?.id === adId && (await ann.get('/api/ads?placement=flow')).data.ads.length === 0 && (await ann.get(`/media/ad/${adId}`)).status === 200);
  await ann.post(`/api/ads/${adId}/view`); await ann.post(`/api/ads/${adId}/view`, { views: 1000 }); await ann.post(`/api/ads/${adId}/click`); await admin.post(`/api/ads/${adId}/view`);
  let row = (await admin.get('/api/admin/ads')).data.ads.find((a) => a.id === adId);
  check('one view per person per day, admin not counted', row.views === 1 && row.clicks === 1, row);
  await ben.post(`/api/ads/${adId}/view`);
  row = (await admin.get('/api/admin/ads')).data.ads.find((a) => a.id === adId);
  check('the view limit stops the ad', row.views === 2 && row.state === 'view limit reached' && (await ann.get('/api/ads?placement=home')).data.ads.length === 0, row);
  await admin.patch(`/api/admin/ads/${adId}`, { maxViews: 0 });
  await ann.post(`/api/ads/${adId}/hide`, { reason: 'Seen too often' });
  check('hidden for that person only', (await ann.get('/api/ads?placement=home')).data.ads.length === 0 && (await ben.get('/api/ads?placement=home')).data.ads.length === 1);
  await admin.put('/api/admin/settings', { ads_enabled: 0 });
  check('master switch turns every ad off', (await ben.get('/api/ads?placement=home')).data.ads.length === 0);
  await admin.put('/api/admin/settings', { ads_enabled: 1 });
  await admin.del(`/api/admin/ads/${adId}`);
  check('deleted ad is gone', !(await admin.get('/api/admin/ads')).data.ads.some((a) => a.id === adId));

  section('Account safety: password, two-step login, devices, deletion');
  const { codeAt } = await import('../src/totp.js');
  check('one-time code matches the RFC 6238 test value', codeAt('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 1) === '287082');
  const other = client('10.7.0.3');
  await other.post('/api/login', { username: 'ann', password: 'password-123' });
  check('password change needs the old password', (await ann.post('/api/password', { current: 'nope-nope', next: 'brand-new-pass' })).status === 403);
  await ann.post('/api/password', { current: 'password-123', next: 'brand-new-pass' });
  check('password change logs out other devices only', (await other.get('/api/sessions')).status === 401 && (await ann.get('/api/sessions')).data.sessions.length === 1);
  const start = (await ann.post('/api/2fa/start', { password: 'brand-new-pass' })).data;
  check('a wrong code does not enable it', (await ann.post('/api/2fa/enable', { code: '000000x' })).status === 400);
  const step = Math.floor(Date.now() / 30000);
  const codes = (await ann.post('/api/2fa/enable', { code: codeAt(start.secret, step) })).data.recoveryCodes;
  const phone = client('10.7.0.4');
  const signIn = (code) => phone.post('/api/login', { username: 'ann', password: 'brand-new-pass', code });
  check('password alone gives no session', (await signIn()).data.needsCode === true && (await phone.get('/api/sessions')).status === 401);
  check('a used code cannot be replayed', (await signIn(codeAt(start.secret, step))).status === 401);
  check('a backup code works once', (await signIn(codes[0])).status === 200 && (await phone.post('/api/logout')).status === 200 && (await signIn(codes[0])).status === 401);
  check('next code logs in', (await signIn(codeAt(start.secret, step + 1))).status === 200);
  await ann.put(`/api/videos/${pollId}/reaction`, { kind: 'like' });
  check('delete needs the password', (await ann.post('/api/account/delete', { password: 'x' })).status === 403);
  const gone = await ann.post('/api/account/delete', { password: 'brand-new-pass' });
  check('account deleted', gone.status === 200 && (await anon.get('/api/users/ann')).status === 404 && (await signIn()).status === 401, gone.data);
  check('their like no longer counts', (await chef.get(`/api/videos/${pollId}`)).data.video.likes === 0);
  check('security headers are set', (await anon.get('/')).headers.get('x-frame-options') === 'DENY');

  section('Announcements, hashtags, badges');
  await admin.post('/api/admin/announcements', { text: 'New today' });
  check('announcement reaches everyone', (await anon.get('/api/announcement')).data.announcement?.text === 'New today' && (await ben.post('/api/admin/announcements', { text: 'x' })).status === 403);
  check('badges come from real posts', (await ben.get('/api/users/chef/badges')).data.badges.some((b) => b.name === 'First post'));
  check('hashtags are suggested from similar posts', (await ben.get('/api/tag-suggestions?text=pasta%20tonight')).data.tags[0] === 'cooking');
  await admin.put('/api/admin/tags/cooking', { rule: 'blocked' });
  check('blocked tag leaves trends, tag page and suggestions', !(await ben.get('/api/trends')).data.tags.some((t) => t.tag === 'cooking')
    && (await ben.get('/api/tags/cooking')).data.posts.length === 0 && !(await ben.get('/api/tag-suggestions?text=pasta')).data.tags.includes('cooking'));
  check('blocked tag leaves For You', !(await ben.get('/api/feed')).data.videos.some((v) => v.caption.includes('#cooking')));
  await admin.put('/api/admin/tags/cooking', { rule: null });
  check('only an admin manages tags', (await ben.put('/api/admin/tags/bikes', { rule: 'blocked' })).status === 403);

  section('Attention signals and screen time');
  const kim = client('10.6.0.1');
  await reg(kim, 'kim');
  await kim.get('/api/tags/bikes');
  const lean = (await kim.get('/api/feed')).data.videos;
  check('browsing a hashtag pulls that topic up', lean[0].caption.includes('#bikes'), lean.slice(0, 2).map((v) => v.caption));
  await kim.post('/api/heartbeat', { seconds: 99999 });
  db.prepare("UPDATE screen_time SET last_at=last_at-30000 WHERE user_id=(SELECT id FROM users WHERE username='kim')").run();
  await kim.post('/api/heartbeat', { seconds: 99999 });
  const seconds = () => db.prepare("SELECT seconds s FROM screen_time WHERE user_id=(SELECT id FROM users WHERE username='kim')").get().s;
  check('screen time follows the server clock, not the page', seconds() >= 29 && seconds() <= 32, seconds());
  check('insights are admin only', (await kim.get('/api/admin/insights')).status === 403 && (await admin.get('/api/admin/insights')).data.users.some((u) => u.username === 'kim'));
  await kim.del('/api/interests');
  check('reset also forgets browsing', (await kim.get('/api/interests')).data.topics.length === 0);

  section('Admin control, chat access and legal records');
  const ina = client('10.5.0.1'), raj = client('10.5.0.2');
  await reg(ina, 'ina'); await reg(raj, 'raj');
  await ina.post('/api/chats/raj', { body: 'meet at five' });
  const inaId = (await users()).ina.id, rajId = (await users()).raj.id;
  check('a user cannot reach oversight routes', (await raj.post(`/api/admin/users/${inaId}/chats/open`, {})).status === 403 && (await raj.get(`/api/admin/users/${inaId}/chats`)).status === 403);
  check('chats are locked by default, even for the admin', (await admin.get(`/api/admin/users/${inaId}/chats`)).status === 423);
  const why = { reason: 'Safety report follow-up' };
  check('admin without two-step cannot open them', (await admin.post(`/api/admin/users/${inaId}/chats/open`, { ...why, code: '123456' })).status === 409);
  const key = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  db.prepare("UPDATE users SET totp_secret=?, totp_last=0 WHERE role='admin'").run(key);
  check('a wrong code does not open them', (await admin.post(`/api/admin/users/${inaId}/chats/open`, { ...why, code: 'abcdef' })).status === 403);
  const opened = await admin.post(`/api/admin/users/${inaId}/chats/open`, { ...why, code: codeAt(key, Math.floor(Date.now() / 30000)) });
  check('reason and code open them, and no pass is sent out', opened.status === 200 && Object.keys(opened.data).join() === 'minutes', opened.data);
  const read = await admin.get(`/api/admin/users/${inaId}/chats/${rajId}`);
  check('admin can read the chat', read.data.messages[0]?.body === 'meet at five', read.data);
  check('the pass covers one account only', (await admin.get(`/api/admin/users/${rajId}/chats`)).status === 423);
  const legal = { authority: 'Cyber Cell', reference: 'ORD-17', reason: 'Account and message records', messages: true };
  const dossier = (await admin.post(`/api/admin/users/${inaId}/records`, legal)).data;
  check('records file holds that account only', dossier.account.username === 'ina' && dossier.messages[0].messages[0].body === 'meet at five' && !JSON.stringify(dossier).includes('pass_hash'), Object.keys(dossier));
  check('records need the order details', (await admin.post(`/api/admin/users/${inaId}/records`, { reason: 'x' })).status === 400);
  const logged = (await admin.get('/api/admin/audit')).data.entries.map((e) => e.action);
  check('opening, reading and records are all logged', ['chats_opened', 'chat_read', 'records_produced'].every((a) => logged.includes(a)));
  db.prepare("UPDATE users SET totp_secret=NULL WHERE role='admin'").run();

  await admin.post(`/api/admin/users/${inaId}/mute`, { hours: 24, reason: 'cool off' });
  check('a muted user cannot message but can browse', (await ina.post('/api/chats/raj', { body: 'hi' })).status === 403 && (await ina.get('/api/feed')).status === 200);
  await admin.post(`/api/admin/users/${inaId}/mute`, { hours: 0, reason: 'done' });
  check('unmute works', (await ina.post('/api/chats/raj', { body: 'hi' })).status === 200);
  await admin.put('/api/admin/settings', { chat_enabled: 0, signups_open: 0 });
  check('switched-off features refuse users', (await ina.post('/api/chats/raj', { body: 'x' })).status === 503 && (await client('10.5.0.9').post('/api/register', { username: 'late', password: 'password-123' })).status === 503);
  await admin.put('/api/admin/settings', { chat_enabled: 1, signups_open: 1 });
  await admin.post(`/api/admin/users/${inaId}/logout`, {});
  check('force logout ends the session', (await ina.get('/api/sessions')).status === 401);

  section('Monitor, earning rules, view corrections, plugins');
  const mon = async () => (await admin.post('/api/admin/monitor/run', {})).data;
  check('monitor is admin only', (await raj.get('/api/admin/monitor')).status === 403);
  await admin.put('/api/admin/watch-words', { word: 'freemoney' });
  await raj.post(`/api/videos/${bikeNew}/comments`, { body: 'get FreeMoney here' });
  let report = await mon();
  const failing = report.checks.filter((c) => !c.ok);
  check('health checks pass on a healthy site', ['Database', 'Money', 'Audit log', 'Program files'].every((n) => !failing.some((c) => c.name === n)), failing);
  check('watched word is flagged, nobody is banned for it', report.flags.some((f) => f.kind === 'Watched word' && f.username === 'raj') && (await raj.get('/api/sessions')).status === 200);
  check('a second run does not repeat flags', (await mon()).flags.filter((f) => f.kind === 'Watched word' && f.username === 'raj').length === 1);
  db.exec('DROP TRIGGER audit_no_update');
  db.prepare('UPDATE audit_log SET reason=? WHERE id=(SELECT MIN(id) FROM audit_log)').run('edited by hand');
  report = await mon();
  check('an edited audit row is noticed', report.checks.find((c) => c.name === 'Audit log').ok === false, report.checks);
  const shown = (await raj.get(`/api/videos/${bikeNew}`)).data.video.views;
  const balance = () => db.prepare('SELECT COALESCE(SUM(amount_cents),0) n FROM ledger').get().n;
  const money = balance();
  await admin.post('/api/admin/adjust', { targetType: 'video', targetId: bikeNew, metric: 'views', delta: 5, reason: 'correction' });
  check('view correction shows, money untouched', (await raj.get(`/api/videos/${bikeNew}`)).data.video.views === shown + 5 && balance() === money);
  await admin.put('/api/admin/settings', { earn_min_followers: 1000 });
  await raj.post(`/api/videos/${bikeNew}/view`);
  check('below the earning rules, a view counts but pays nothing', db.prepare('SELECT rate_cents r FROM views WHERE video_id=? ORDER BY id DESC').get(bikeNew).r === 0);
  await admin.put('/api/admin/settings', { earn_min_followers: 0 });

  section('Gmail sign-in with Yes or No');
  const g_gm = { address: 'velt.owner@gmail.com', appPassword: 'abcd abcd abcd abcd', siteUrl: 'http://velt.test' };
  check('a wrong app password is not saved', (await admin.put('/api/admin/mail', { ...g_gm, appPassword: 'x'.repeat(16) })).status === 400 && !(await admin.get('/api/admin/mail')).data.on);
  const g_on = await admin.put('/api/admin/mail', g_gm);
  check('connects after a test mail, password never returned', g_on.data.on && !JSON.stringify(g_on.data).includes('abcdabcd'), g_on.data);
  const g_tokenOf = () => /#\/confirm\/([\w-]+)\/yes/.exec(mails.at(-1).body)[1];
  const gsam = client('10.4.0.1'), g_phone = client('10.4.0.2');
  check('only Gmail is accepted', (await gsam.post('/api/register', { username: 'gita', password: 'password-123', email: 'gita@yahoo.com' })).status === 400);
  const g_asked = await gsam.post('/api/register', { username: 'gita', password: 'password-123', email: 'G.ita+x@gmail.com' });
  check('sign-up waits for Gmail and makes no account yet', g_asked.data.waiting && mails.at(-1).to === 'gita@gmail.com' && !db.prepare("SELECT 1 FROM users WHERE username='gita'").get(), g_asked.data);
  check('nothing happens before an answer', (await gsam.post('/api/approval/wait', { key: g_asked.data.waiting })).data.status === 'waiting' && (await gsam.get('/api/sessions')).status === 401);
  await g_phone.post('/api/approval/answer', { token: g_tokenOf(), answer: 'yes' });
  check('Yes creates the account and signs in the waiting browser only', (await gsam.post('/api/approval/wait', { key: g_asked.data.waiting })).data.status === 'yes' && (await gsam.get('/api/sessions')).status === 200 && (await g_phone.get('/api/sessions')).status === 401);
  check('same inbox cannot sign up twice', (await client('10.4.0.3').post('/api/register', { username: 'gita2', password: 'password-123', email: 'gita@gmail.com' })).status === 409);
  const g_thief = client('10.4.0.4');
  const g_tried = await g_thief.post('/api/login', { username: 'gita@gmail.com', password: 'password-123' });
  check('a correct password alone does not log in', g_tried.data.waiting && (await g_thief.get('/api/sessions')).status === 401, g_tried.data);
  const g_no = g_tokenOf();
  await g_phone.post('/api/approval/answer', { token: g_no, answer: 'no' });
  check('No keeps them out', (await g_thief.post('/api/approval/wait', { key: g_tried.data.waiting })).data.status === 'no' && (await g_thief.get('/api/sessions')).status === 401);
  check('an answer cannot be replayed', [409, 410].includes((await g_phone.post('/api/approval/answer', { token: g_no, answer: 'yes' })).status));
  check('gmail settings are admin only', (await gsam.get('/api/admin/mail')).status === 403);
  await admin.put('/api/admin/mail', { remove: true });
  check('turned off, login works as before', (await client('10.4.0.5').post('/api/login', { username: 'gita', password: 'password-123' })).data.ok === true);

  section('Self-checks and browser error reports');
  const health = (await admin.post('/api/admin/monitor/run', {})).data;
  check('the server visits its own pages', health.checks.find((c) => c.name === 'Pages answer')?.ok === true, health.checks);
  check('a browser can report a broken screen', (await client('10.3.0.1').post('/api/client-error', { where: '#/x', message: 'boom in screen' })).status === 200);
  await client('10.3.0.2').post('/api/client-error', { where: '#/x', message: 'boom in screen' });
  const seen = (await admin.get('/api/admin/monitor')).data;
  check('reports are grouped and do not fail health', seen.browserErrors[0].times === 2 && seen.checks.find((c) => c.name === 'Recent errors').ok, seen.browserErrors);
  const chart = (await admin.get('/api/admin/overview')).data.daily;
  check('overview charts have 14 days of real numbers', chart.days.length === 14 && chart.signups.at(-1) > 0 && chart.views.length === 14, chart);

  check('no server errors logged', !/TypeError|ReferenceError|SqliteError|Something went wrong| at .*\.js:\d/.test(serverLog), serverLog.slice(-1500));
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

// presign() is imported from the app, so point that import at the throwaway folder too.
process.env.VELT_DATA = DATA;
try {
  await main();
} catch (err) {
  failed++;
  console.error('\nTest run crashed:', err, '\n', serverLog.slice(-2000));
} finally {
  server.kill();
  mock.close(); smtp.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  setTimeout(() => { fs.rmSync(DATA, { recursive: true, force: true }); process.exit(failed ? 1 : 0); }, 300);
}
