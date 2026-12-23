// Ads the site owner sells and runs. No outside ad network and no tracking scripts.
// A view or click counts once per person per ad per day, so numbers shown to advertisers cannot be pumped.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { route, readToFile, sendFile } from '../http.js';
import { get, all, run, tx, now } from '../db.js';
import { VIDEO_DIR } from '../config.js';
import { fail, text, int, website } from '../util.js';
import { readSession, clientIp } from '../auth.js';
import { rateLimit } from '../security.js';
import { setting } from '../settings.js';
import { audit } from '../notify.js';
import { sniffImage, inspectVideo } from '../media.js';
import { isAdmin } from '../social.js';

const A = { auth: 'admin' };
const PLACEMENTS = ['home', 'flow'];
const day = (t = now()) => new Date(t).toISOString().slice(0, 10);
const viewerKey = (req, user) => (user ? `u${user.id}` : `i${clientIp(req)}`);
const views = (id) => get("SELECT COUNT(*) n FROM ad_events WHERE ad_id=? AND kind='view'", id).n;
const isLive = (ad) => !!ad && ad.status === 'active' && !!ad.file && (!ad.start_at || ad.start_at <= now()) && (!ad.end_at || ad.end_at > now())
  && (!ad.max_views || views(ad.id) < ad.max_views);
const card = (ad) => ({ id: ad.id, advertiser: ad.advertiser, headline: ad.headline, link: ad.link, mime: ad.mime, src: `/media/ad/${ad.id}` });

route('GET', '/api/ads', {}, ({ req, user, query }) => {
  const placement = query.get('placement');
  const every = setting('ads_every_n_posts');
  if (!setting('ads_enabled') || !PLACEMENTS.includes(placement)) return { ads: [], every };
  const hidden = new Set(user ? all('SELECT ad_id id FROM ad_hides WHERE user_id=?', user.id).map((r) => r.id) : []);
  const key = viewerKey(req, user);
  // Ads this person has not seen today go first, then in random order.
  const ads = all("SELECT * FROM ads WHERE status='active'").filter((ad) => isLive(ad) && !hidden.has(ad.id) && ad.placements.split(',').includes(placement))
    .map((ad) => ({ ad, seen: get("SELECT 1 FROM ad_events WHERE ad_id=? AND viewer=? AND day=? AND kind='view'", ad.id, key, day()) ? 1 : 0, roll: Math.random() }))
    .sort((a, b) => a.seen - b.seen || a.roll - b.roll).slice(0, 10).map((x) => card(x.ad));
  return { ads, every };
});

for (const kind of ['view', 'click']) {
  route('POST', `/api/ads/:id/${kind}`, {}, ({ req, user, params }) => {
    const ad = get('SELECT * FROM ads WHERE id=?', int(params.id));
    if (!isLive(ad)) return { counted: false };
    if (isAdmin(user) || user?.is_bot) return { counted: false };
    const key = viewerKey(req, user);
    rateLimit('ad', key, 60_000);
    return { counted: !!run('INSERT OR IGNORE INTO ad_events(ad_id,viewer,day,kind,created_at) VALUES(?,?,?,?,?)', ad.id, key, day(), kind, now()).changes };
  });
}

route('POST', '/api/ads/:id/hide', { auth: 'user' }, ({ user, params, body }) => {
  const id = int(params.id);
  if (!get('SELECT 1 FROM ads WHERE id=?', id)) fail(404, 'Not found');
  run('INSERT OR REPLACE INTO ad_hides(ad_id,user_id,reason,created_at) VALUES(?,?,?,?)', id, user.id, text(body.reason || '', { name: 'Reason', max: 100 }), now());
  return { ok: true };
});

route('GET', '/media/ad/:id', { raw: true }, ({ req, res, params }) => {
  const ad = get('SELECT * FROM ads WHERE id=?', int(params.id));
  if (!ad?.file || (ad.status !== 'active' && readSession(req)?.user.role !== 'admin')) fail(404, 'Not found');
  sendFile(req, res, path.join(VIDEO_DIR, ad.file), ad.mime, { 'Cache-Control': 'private, max-age=300' });
});

/* ---------- admin ---------- */
function fields(body, old = {}) {
  const pick = (name, column, parse) => (body[name] === undefined ? old[column] : parse(body[name]));
  const when = (v) => (v ? int(v, 'date') : null);
  const next = {
    name: pick('name', 'name', (v) => text(v, { name: 'Name', min: 1, max: 60 })),
    advertiser: pick('advertiser', 'advertiser', (v) => text(v, { name: 'Advertiser', min: 1, max: 60 })),
    headline: pick('headline', 'headline', (v) => text(v, { name: 'Headline', min: 1, max: 120 })),
    link: pick('link', 'link', (v) => website(v || '')),
    placements: pick('placements', 'placements', (v) => {
      const list = PLACEMENTS.filter((p) => Array.isArray(v) && v.includes(p));
      if (!list.length) fail(400, 'Choose where the ad shows');
      return list.join(',');
    }),
    start_at: pick('startAt', 'start_at', when),
    end_at: pick('endAt', 'end_at', when),
    max_views: pick('maxViews', 'max_views', (v) => (v ? int(v, 'maxViews') : 0)),
  };
  if (!next.name || !next.advertiser || !next.headline || !next.placements) fail(400, 'Name, advertiser, headline and placement are needed');
  if (next.start_at && next.end_at && next.end_at <= next.start_at) fail(400, 'The end date must be after the start date');
  return next;
}
const COLUMNS = ['name', 'advertiser', 'headline', 'link', 'placements', 'start_at', 'end_at', 'max_views'];
const find = (params) => get("SELECT * FROM ads WHERE id=? AND status<>'deleted'", int(params.id)) || fail(404, 'Ad not found');

route('GET', '/api/admin/ads', A, () => ({
  enabled: !!setting('ads_enabled'), every: setting('ads_every_n_posts'),
  ads: all("SELECT * FROM ads WHERE status<>'deleted' ORDER BY id DESC").map((ad) => {
    const count = (kind) => get('SELECT COUNT(*) n FROM ad_events WHERE ad_id=? AND kind=?', ad.id, kind).n;
    const seen = count('view'), clicks = count('click');
    const state = ad.status === 'paused' ? (ad.file ? 'paused' : 'needs a picture or video') : isLive(ad) ? 'running'
      : ad.start_at > now() ? 'scheduled' : ad.end_at && ad.end_at <= now() ? 'ended' : 'view limit reached';
    return { id: ad.id, name: ad.name, advertiser: ad.advertiser, headline: ad.headline, link: ad.link, placements: ad.placements.split(','), status: ad.status, state,
      startAt: ad.start_at, endAt: ad.end_at, maxViews: ad.max_views, src: ad.file ? `/media/ad/${ad.id}` : null, mime: ad.mime,
      views: seen, clicks, ctr: seen ? Math.round((clicks / seen) * 1000) / 10 : 0,
      hides: all('SELECT reason, COUNT(*) n FROM ad_hides WHERE ad_id=? GROUP BY reason', ad.id),
      daily: all("SELECT day, SUM(kind='view') views, SUM(kind='click') clicks FROM ad_events WHERE ad_id=? AND day>=? GROUP BY day ORDER BY day", ad.id, day(now() - 13 * 86400_000)) };
  }),
}));

route('POST', '/api/admin/ads', A, ({ user, body }) => {
  const ad = fields(body);
  const id = Number(run(`INSERT INTO ads(${COLUMNS.join(',')},status,created_at) VALUES(${COLUMNS.map(() => '?').join(',')},'paused',?)`, ...COLUMNS.map((c) => ad[c] ?? (c === 'link' ? '' : c === 'max_views' ? 0 : null)), now()).lastInsertRowid);
  audit({ adminId: user.id, action: 'ad_created', targetType: 'ad', targetId: id, newValue: ad.name });
  return { id };
});

route('PUT', '/api/admin/ads/:id/file', { auth: 'admin', raw: true }, async ({ req, user, params }) => {
  const ad = find(params);
  const tmp = path.join(VIDEO_DIR, `ad-${crypto.randomUUID()}.part`);
  await readToFile(req, tmp, setting('max_upload_mb') * 1024 * 1024);
  const head = Buffer.alloc(32);
  const fd = fs.openSync(tmp, 'r');
  fs.readSync(fd, head, 0, 32, 0);
  fs.closeSync(fd);
  const image = sniffImage(head);
  const info = image ? { ext: image, mime: `image/${image === 'jpg' ? 'jpeg' : image}` } : inspectVideo(tmp);
  if (!info) { fs.rmSync(tmp, { force: true }); fail(415, 'Use a JPG, PNG, GIF or WebP picture, or an MP4, WebM or MOV video'); }
  const file = `ad-${crypto.randomUUID()}.${info.ext}`;
  fs.renameSync(tmp, path.join(VIDEO_DIR, file));
  if (ad.file) fs.rmSync(path.join(VIDEO_DIR, ad.file), { force: true });
  run('UPDATE ads SET file=?, mime=? WHERE id=?', file, info.mime, ad.id);
  audit({ adminId: user.id, action: 'ad_media', targetType: 'ad', targetId: ad.id });
  return { ok: true };
});

route('PATCH', '/api/admin/ads/:id', A, ({ user, params, body }) => {
  const old = find(params);
  const ad = fields(body, old);
  let status = old.status;
  if (body.status !== undefined) {
    if (!['active', 'paused'].includes(body.status)) fail(400, 'Unknown status');
    if (body.status === 'active' && !old.file) fail(409, 'Add a picture or video before starting the ad');
    status = body.status;
  }
  tx(() => {
    run(`UPDATE ads SET ${COLUMNS.map((c) => `${c}=?`).join(',')}, status=? WHERE id=?`, ...COLUMNS.map((c) => ad[c]), status, old.id);
    audit({ adminId: user.id, action: 'ad_changed', targetType: 'ad', targetId: old.id, oldValue: { status: old.status, headline: old.headline, link: old.link }, newValue: { status, headline: ad.headline, link: ad.link } });
  });
  return { ok: true };
});

route('DELETE', '/api/admin/ads/:id', A, ({ user, params }) => {
  const ad = find(params);
  run("UPDATE ads SET status='deleted' WHERE id=?", ad.id);
  audit({ adminId: user.id, action: 'ad_deleted', targetType: 'ad', targetId: ad.id, oldValue: ad.name });
  return { ok: true };
});
