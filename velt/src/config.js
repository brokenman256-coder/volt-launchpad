import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA = path.resolve(process.env.VELT_DATA || path.join(ROOT, 'data'));
export const MEDIA = path.join(DATA, 'media');
export const VIDEO_DIR = path.join(MEDIA, 'videos');
export const AVATAR_DIR = path.join(MEDIA, 'avatars');
export const BACKUP_DIR = path.join(DATA, 'backups');
export const PUBLIC_DIR = path.join(ROOT, 'public');
export const PORT = Number(process.env.PORT || 3000);
export const HOST = process.env.HOST || '0.0.0.0';
// Only set this when Velt sits behind a proxy/tunnel you control: it makes the
// server believe CF-Connecting-IP / X-Forwarded-For.
export const TRUST_PROXY = process.env.VELT_TRUST_PROXY === '1';

for (const dir of [DATA, VIDEO_DIR, AVATAR_DIR, BACKUP_DIR]) fs.mkdirSync(dir, { recursive: true });
