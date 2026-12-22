// Identifies uploads by their bytes (never by the file name) and reads video duration.
import fs from 'node:fs';

export function sniffImage(buf) {
  if (buf.length > 12) {
    if (buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
    if (buf.toString('latin1', 0, 4) === 'GIF8') return 'gif';
    if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  }
  return null;
}

/** Returns {ext, mime, duration} or null when the file is not an mp4, webm or mov video. */
export function inspectVideo(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 32) return null;
  if (buf.readUInt32BE(0) === 0x1a45dfa3) return webm(buf);
  const first = buf.toString('latin1', 4, 8);
  if (!['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(first)) return null;
  return isoMedia(buf, first === 'ftyp' ? buf.toString('latin1', 8, 12) : 'qt  ');
}

function* boxes(buf, start, end) {
  let p = start;
  while (p + 8 <= end) {
    let size = buf.readUInt32BE(p);
    let head = 8;
    const type = buf.toString('latin1', p + 4, p + 8);
    if (size === 1) {
      if (p + 16 > end) return;
      size = Number(buf.readBigUInt64BE(p + 8));
      head = 16;
    } else if (size === 0) size = end - p;
    if (size < head || p + size > end) return;
    yield { type, body: p + head, end: p + size };
    p += size;
  }
}
const child = (buf, box, type) => {
  if (!box) return null;
  for (const b of boxes(buf, box.body, box.end)) if (b.type === type) return b;
  return null;
};
const children = (buf, box, type) => [...boxes(buf, box.body, box.end)].filter((b) => b.type === type);
/** timescale + duration from mvhd / mdhd */
function header(buf, box) {
  const v1 = buf[box.body] === 1;
  const at = box.body + (v1 ? 20 : 12);
  return { scale: buf.readUInt32BE(at), duration: v1 ? Number(buf.readBigUInt64BE(at + 4)) : buf.readUInt32BE(at + 4) };
}

function isoMedia(buf, brand) {
  try {
    const top = [...boxes(buf, 0, buf.length)];
    const moov = top.find((b) => b.type === 'moov');
    if (!moov) return null;
    const tracks = new Map();
    let hasVideo = false;
    for (const trak of children(buf, moov, 'trak')) {
      const tkhd = child(buf, trak, 'tkhd');
      const mdia = child(buf, trak, 'mdia');
      const mdhd = child(buf, mdia, 'mdhd');
      const hdlr = child(buf, mdia, 'hdlr');
      if (!tkhd || !mdhd || !hdlr) continue;
      if (buf.toString('latin1', hdlr.body + 8, hdlr.body + 12) === 'vide') hasVideo = true;
      tracks.set(buf.readUInt32BE(tkhd.body + (buf[tkhd.body] === 1 ? 20 : 12)), { scale: header(buf, mdhd).scale, def: 0, end: 0 });
    }
    if (!hasVideo) return null;
    const mvhd = header(buf, child(buf, moov, 'mvhd'));
    let duration = mvhd.scale ? mvhd.duration / mvhd.scale : 0;
    // Fragmented files (phone and browser recorders) keep timing in movie fragments.
    const mvex = child(buf, moov, 'mvex');
    if (mvex) for (const trex of children(buf, mvex, 'trex')) {
      const t = tracks.get(buf.readUInt32BE(trex.body + 4));
      if (t) t.def = buf.readUInt32BE(trex.body + 12);
    }
    for (const moof of top.filter((b) => b.type === 'moof')) {
      for (const traf of children(buf, moof, 'traf')) {
        const tfhd = child(buf, traf, 'tfhd');
        const flags = buf.readUInt32BE(tfhd.body) & 0xffffff;
        const t = tracks.get(buf.readUInt32BE(tfhd.body + 4));
        if (!t) continue;
        let at = tfhd.body + 8 + (flags & 1 ? 8 : 0) + (flags & 2 ? 4 : 0);
        const def = flags & 8 ? buf.readUInt32BE(at) : t.def;
        const tfdt = child(buf, traf, 'tfdt');
        let time = tfdt ? (buf[tfdt.body] === 1 ? Number(buf.readBigUInt64BE(tfdt.body + 4)) : buf.readUInt32BE(tfdt.body + 4)) : t.end;
        for (const trun of children(buf, traf, 'trun')) {
          const f = buf.readUInt32BE(trun.body) & 0xffffff;
          const n = buf.readUInt32BE(trun.body + 4);
          let p = trun.body + 8 + (f & 1 ? 4 : 0) + (f & 4 ? 4 : 0);
          if (!(f & 0x100)) time += n * def;
          else for (let i = 0; i < n; i++) {
            time += buf.readUInt32BE(p);
            p += 4 + (f & 0x200 ? 4 : 0) + (f & 0x400 ? 4 : 0) + (f & 0x800 ? 4 : 0);
          }
        }
        t.end = Math.max(t.end, time);
      }
    }
    for (const t of tracks.values()) if (t.scale) duration = Math.max(duration, t.end / t.scale);
    if (!(duration > 0)) return null;
    return brand === 'qt  ' ? { ext: 'mov', mime: 'video/quicktime', duration } : { ext: 'mp4', mime: 'video/mp4', duration };
  } catch {
    return null;
  }
}

function webm(buf) {
  // Walks EBML elements, stepping into the containers we care about (handles unknown sizes).
  const DESCEND = new Set([0x1a45dfa3, 0x18538067, 0x1549a966, 0x1f43b675, 0xa0, 0x1654ae6b, 0xae]);
  let p = 0, docType = '', scale = 1_000_000, declared = 0, cluster = 0, last = 0, hasVideo = false;
  const vint = (keepMarker) => {
    const first = buf[p];
    if (!first) return null;
    let len = 1;
    while (!(first & (0x80 >> (len - 1)))) len++;
    if (p + len > buf.length) return null;
    let v = keepMarker ? first : first & (0xff >> len);
    let unknown = !keepMarker && v === 0xff >> len;
    for (let i = 1; i < len; i++) {
      v = v * 256 + buf[p + i];
      if (buf[p + i] !== 0xff) unknown = false;
    }
    p += len;
    return { v, unknown };
  };
  const uint = (at, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + buf[at + i]; return v; };
  while (p < buf.length - 1) {
    const id = vint(true);
    const size = id && vint(false);
    if (!size) break;
    if (DESCEND.has(id.v)) continue;
    if (size.unknown || p + size.v > buf.length) break;
    const n = size.v;
    if (id.v === 0x4282) docType = buf.toString('latin1', p, p + n).replace(/\0+$/, '');
    else if (id.v === 0x2ad7b1) scale = uint(p, n);
    else if (id.v === 0x4489) declared = n === 4 ? buf.readFloatBE(p) : n === 8 ? buf.readDoubleBE(p) : 0;
    else if (id.v === 0x83 && uint(p, n) === 1) hasVideo = true;
    else if (id.v === 0xe7) cluster = uint(p, n);
    else if ((id.v === 0xa3 || id.v === 0xa1) && n > 3) {
      const track = buf[p] & 0x80 ? 1 : 2;
      last = Math.max(last, cluster + buf.readInt16BE(p + track));
    }
    p += n;
  }
  const duration = (Math.max(declared, last) * scale) / 1e9;
  if (docType !== 'webm' || !hasVideo || !(duration > 0)) return null;
  return { ext: 'webm', mime: 'video/webm', duration };
}
