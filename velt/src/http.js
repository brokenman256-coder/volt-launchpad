import fs from 'node:fs';
import { finished } from 'node:stream/promises';
import { fail } from './util.js';

const routes = [];
/** route('POST', '/api/videos/:id/view', {auth:'user'}, handler) ; auth: none | user | admin | appeal */
export function route(method, pattern, opts, handler) {
  const names = [];
  const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, n) => (names.push(n), '([^/]+)'))}$`);
  routes.push({ method, re, names, auth: opts.auth || 'none', raw: !!opts.raw, handler });
}

export function match(method, pathname) {
  for (const r of routes) {
    if (r.method !== method) continue;
    const m = r.re.exec(pathname);
    if (m) {
      const params = {};
      r.names.forEach((n, i) => {
        try { params[n] = decodeURIComponent(m[i + 1]); } catch { params[n] = ''; }
      });
      return { ...r, params };
    }
  }
  return null;
}

export async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 64 * 1024) fail(413, 'Request is too large');
    chunks.push(c);
  }
  if (!size) return {};
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {}
  fail(400, 'Body must be a JSON object');
}

/** Streams a request body to disk, refusing anything over maxBytes. */
export async function readToFile(req, file, maxBytes) {
  if (Number(req.headers['content-length'] || 0) > maxBytes) fail(413, 'File is too large');
  const out = fs.createWriteStream(file);
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > maxBytes) fail(413, 'File is too large');
      if (!out.write(chunk)) await new Promise((ok) => out.once('drain', ok));
    }
    out.end();
    await finished(out);
  } catch (err) {
    out.destroy();
    fs.rmSync(file, { force: true });
    throw err;
  }
  return size;
}

export function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(data) });
  res.end(data);
}

export function sendFile(req, res, file, type, headers = {}) {
  let stat;
  try { stat = fs.statSync(file); } catch { return sendJson(res, 404, { error: 'Not found' }); }
  const base = { 'Content-Type': type, 'Accept-Ranges': 'bytes', ...headers };
  let start = 0, end = stat.size - 1, status = 200;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(end, Number(range[2]));
    } else start = Math.max(0, stat.size - Number(range[2]));
    if (start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      return res.end();
    }
    status = 206;
    base['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
  }
  base['Content-Length'] = end - start + 1;
  res.writeHead(status, base);
  if (req.method === 'HEAD' || stat.size === 0) return res.end();
  const stream = fs.createReadStream(file, { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
