// Loads the owner's own ranking code from the plugins folder. Local files only: nothing can be uploaded from the web.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './config.js';

const DIR = process.env.VELT_PLUGINS || path.join(ROOT, 'plugins');
export const plugins = [];

for (const file of fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => /\.m?js$/.test(f)).sort() : []) {
  try {
    const mod = await import(pathToFileURL(path.join(DIR, file)).href);
    if (typeof mod.score !== 'function') throw new Error('it has no score() function');
    plugins.push({ file, name: String(mod.name || file), run: mod.score, failures: 0, error: null });
  } catch (err) {
    plugins.push({ file, name: file, run: null, failures: 0, error: `Not loaded: ${err.message}` });
  }
}

export function pluginScore(viewerId, v) {
  let total = 0;
  for (const p of plugins) {
    if (!p.run || p.failures >= 5) continue;
    try {
      const n = Number(p.run({ viewerId, post: { id: v.id, creatorId: v.user_id, caption: v.caption, kind: v.kind, createdAt: v.created_at } }));
      if (Number.isFinite(n)) total += Math.max(-5, Math.min(5, n));
    } catch (err) {
      p.failures += 1;
      p.error = err.message;
    }
  }
  return total;
}
