// Cloudflare Stream (preferred) or R2. Credentials live in data/cloudflare.json, never in git or backups.
// API shapes: developers.cloudflare.com/stream/uploading-videos/direct-creator-uploads/
//             developers.cloudflare.com/stream/viewing-videos/download-videos/
//             developers.cloudflare.com/r2/api/s3/presigned-urls/
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA, VIDEO_DIR } from './config.js';
import { all, get, run } from './db.js';
import { fail } from './util.js';

const FILE = path.join(DATA, 'cloudflare.json');
const API = () => process.env.VELT_CF_API_BASE || 'https://api.cloudflare.com/client/v4';
const FIELDS = ['accountId', 'streamToken', 'r2AccessKeyId', 'r2SecretAccessKey', 'r2Bucket', 'r2PublicUrl'];
const SECRET = ['streamToken', 'r2SecretAccessKey'];
let lastCheck = null;

export function cfConfig() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return {};
  }
}
export function cfMode(c = cfConfig()) {
  if (c.accountId && c.streamToken) return 'stream';
  if (c.accountId && c.r2AccessKeyId && c.r2SecretAccessKey && c.r2Bucket) return 'r2';
  return null;
}
/** Settings for the admin screen: secrets are reported as set/unset, never returned. */
export function cfStatus() {
  const c = cfConfig();
  const out = { mode: cfMode(c), lastCheck };
  for (const f of FIELDS) out[f] = SECRET.includes(f) ? '' : c[f] || '';
  for (const f of SECRET) out[`${f}Set`] = !!c[f];
  return out;
}
export function saveCf(input) {
  const c = cfConfig();
  for (const f of FIELDS) {
    if (typeof input[f] !== 'string') continue;
    const v = input[f].trim();
    if (SECRET.includes(f) && !v) continue; // blank keeps the stored secret
    if (v.length > 500) fail(400, `${f} is too long`);
    if (v && f === 'accountId' && !/^[A-Za-z0-9]{1,64}$/.test(v)) fail(400, 'Account id should be letters and numbers');
    if (v && f === 'r2Bucket' && !/^[a-z0-9-]{3,63}$/.test(v)) fail(400, 'Bucket names use lowercase letters, numbers and dashes');
    if (v && f === 'r2PublicUrl' && !/^https:\/\//.test(v)) fail(400, 'Public URL must start with https://');
    c[f] = v;
  }
  for (const f of Array.isArray(input.clear) ? input.clear : []) if (FIELDS.includes(f)) delete c[f];
  fs.writeFileSync(FILE, JSON.stringify(c, null, 1), { mode: 0o600 });
  lastCheck = null;
}

const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

/** AWS SigV4 query-string presigning (R2 uses region "auto", service "s3"). */
export function presign({ method, host, pathname, accessKeyId, secretAccessKey, region = 'auto', expires = 3600, date = new Date(), query = {} }) {
  const stamp = date.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const scope = `${stamp.slice(0, 8)}/${region}/s3/aws4_request`;
  const params = {
    ...query, 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${accessKeyId}/${scope}`,
    'X-Amz-Date': stamp, 'X-Amz-Expires': String(expires), 'X-Amz-SignedHeaders': 'host',
  };
  const qs = Object.keys(params).sort().map((k) => `${enc(k)}=${enc(params[k])}`).join('&');
  const uri = pathname.split('/').map(enc).join('/');
  const canonical = [method, uri, qs, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, crypto.createHash('sha256').update(canonical).digest('hex')].join('\n');
  const key = ['s3', 'aws4_request'].reduce(hmac, hmac(hmac(`AWS4${secretAccessKey}`, stamp.slice(0, 8)), region));
  return `https://${host}${uri}?${qs}&X-Amz-Signature=${hmac(key, toSign).toString('hex')}`;
}

function r2Url(c, method, key, expires = 3600, query) {
  const url = presign({ method, host: `${c.accountId}.r2.cloudflarestorage.com`, pathname: `/${c.r2Bucket}${key ? `/${key}` : ''}`,
    accessKeyId: c.r2AccessKeyId, secretAccessKey: c.r2SecretAccessKey, expires, query });
  const override = process.env.VELT_CF_R2_BASE; // tests only
  return override ? url.replace(/^https:\/\/[^/]+/, override) : url;
}

async function stream(c, pathname, init = {}) {
  const res = await fetch(`${API()}/accounts/${c.accountId}/stream${pathname}`, {
    ...init, signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${c.streamToken}`, 'Content-Type': 'application/json' },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false) throw new Error(body.errors?.[0]?.message || `Cloudflare answered ${res.status}`);
  return body.result;
}

export async function testConnection() {
  const c = cfConfig();
  const mode = cfMode(c);
  if (!mode) fail(400, 'Cloudflare not connected: fill in the Stream or R2 settings first');
  try {
    if (mode === 'stream') await stream(c, '?limit=1');
    else {
      const res = await fetch(r2Url(c, 'GET', '', 60, { 'list-type': '2', 'max-keys': '1' }), { signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`R2 answered ${res.status}`);
    }
    lastCheck = { ok: true, at: Date.now(), message: `Connected to Cloudflare ${mode === 'stream' ? 'Stream' : 'R2'}` };
  } catch (err) {
    lastCheck = { ok: false, at: Date.now(), message: err.message };
  }
  return lastCheck;
}

/** One-time upload target for the browser. Returns null (local only) when not configured or unreachable. */
export async function createUpload(video) {
  const c = cfConfig();
  const mode = cfMode(c);
  if (!mode) return null;
  try {
    if (mode === 'stream') {
      const r = await stream(c, '/direct_upload', { method: 'POST', body: JSON.stringify({ maxDurationSeconds: Math.ceil(video.duration) + 5, meta: { name: `velt-${video.id}` } }) });
      run("UPDATE videos SET cf_kind='stream', cf_ref=?, cf_status='uploading' WHERE id=?", r.uid, video.id);
      return { kind: 'stream', url: r.uploadURL };
    }
    const key = `videos/${crypto.randomUUID()}${path.extname(video.file)}`;
    run("UPDATE videos SET cf_kind='r2', cf_ref=?, cf_status='uploading' WHERE id=?", key, video.id);
    return { kind: 'r2', url: r2Url(c, 'PUT', key, 3600), contentType: video.mime };
  } catch (err) {
    lastCheck = { ok: false, at: Date.now(), message: err.message };
    run("UPDATE videos SET cf_status='failed' WHERE id=?", video.id);
    return null;
  }
}

/** Ask Cloudflare whether the bytes really arrived; only then switch playback away from the local copy. */
export async function refreshUpload(videoId) {
  const v = get('SELECT * FROM videos WHERE id=?', videoId);
  const c = cfConfig();
  if (!v?.cf_ref || !cfMode(c) || v.cf_status === 'ready') return v?.cf_status || null;
  let status = 'processing';
  let url = null;
  try {
    if (v.cf_kind === 'r2') {
      const res = await fetch(r2Url(c, 'HEAD', v.cf_ref, 60), { method: 'HEAD', signal: AbortSignal.timeout(15000) });
      status = res.ok && Number(res.headers.get('content-length')) === v.size ? 'ready' : 'failed';
    } else {
      const info = await stream(c, `/${v.cf_ref}`);
      if (info.status?.state === 'error') status = 'failed';
      else if (info.readyToStream) {
        // The feed uses a plain <video> element, so ask Stream for its MP4 download.
        let dl = (await stream(c, `/${v.cf_ref}/downloads`))?.default;
        if (!dl) dl = (await stream(c, `/${v.cf_ref}/downloads`, { method: 'POST' }))?.default;
        if (dl?.status === 'ready') [status, url] = ['ready', dl.url];
      }
    }
  } catch (err) {
    lastCheck = { ok: false, at: Date.now(), message: err.message };
  }
  run('UPDATE videos SET cf_status=?, cf_url=? WHERE id=?', status, url, videoId);
  return status;
}

export function playbackUrl(v) {
  if (v.cf_status !== 'ready') return null;
  if (v.cf_kind === 'stream') return v.cf_url;
  const c = cfConfig();
  if (cfMode(c) === null) return null;
  return c.r2PublicUrl ? `${c.r2PublicUrl.replace(/\/$/, '')}/${v.cf_ref}` : r2Url(c, 'GET', v.cf_ref, 6 * 3600);
}

export function startCloudflarePoller() {
  setInterval(async () => {
    for (const v of all("SELECT id FROM videos WHERE cf_status='processing' AND created_at>?", Date.now() - 86400_000)) await refreshUpload(v.id);
  }, 30_000).unref();
}

export const localFile = (v) => path.join(VIDEO_DIR, v.file);
