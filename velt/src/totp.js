// Time-based one-time codes (RFC 6238), the kind Google Authenticator and similar apps show.
import crypto from 'node:crypto';

const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const newSecret = () => [...crypto.randomBytes(32)].map((b) => A[b & 31]).join('');

function decode(secret) {
  let bits = 0, value = 0;
  const out = [];
  for (const c of secret) {
    value = ((value << 5) | A.indexOf(c)) & 0xffff;
    bits += 5;
    if (bits >= 8) { bits -= 8; out.push((value >> bits) & 0xff); }
  }
  return Buffer.from(out);
}

export function codeAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', decode(secret)).update(counter).digest();
  const at = h[h.length - 1] & 15;
  return String((h.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Returns the time step the code belongs to, or null. A step at or before lastStep cannot be used again. */
export function checkCode(secret, code, lastStep = 0, at = Date.now()) {
  const given = Buffer.from(String(code ?? '').replace(/\s/g, ''));
  const step = Math.floor(at / 30_000);
  for (const s of [step, step - 1, step + 1]) {
    const want = Buffer.from(codeAt(secret, s));
    if (s > lastStep && given.length === want.length && crypto.timingSafeEqual(given, want)) return s;
  }
  return null;
}
