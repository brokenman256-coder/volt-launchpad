// "Make one for me": draws a picture post, or records a short animated video, from the person's own words.
// It runs in the browser with no outside service; designs are templates, not AI.
const STYLES = {
  Aurora: ['#12b8a6', '#7c5cf0', '#ff6b5e'], Sunset: ['#ff6b5e', '#ff9f43', '#8b5cf6'],
  Night: ['#17142b', '#2b2a6b', '#12b8a6'], Candy: ['#f368e0', '#54a0ff', '#48dbfb'],
};
export const STYLE_NAMES = Object.keys(STYLES);
export const canAnimate = () => typeof MediaRecorder !== 'undefined' && !!HTMLCanvasElement.prototype.captureStream;

function lines(ctx, words, width) {
  const out = [''];
  for (const word of words.split(/\s+/)) {
    const next = out[out.length - 1] ? `${out[out.length - 1]} ${word}` : word;
    if (ctx.measureText(next).width > width && out[out.length - 1]) out.push(word);
    else out[out.length - 1] = next;
  }
  return out;
}

// t runs 0..1 over the clip; a still picture is the last moment (t = 1).
function paint(ctx, w, h, text, style, t, seed) {
  const [a, b, c] = STYLES[style];
  const g = ctx.createLinearGradient(0, 0, w * (0.6 + 0.4 * t), h);
  g.addColorStop(0, a); g.addColorStop(0.55, b); g.addColorStop(1, c);
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 9; i += 1) {
    const r = ((seed * (i + 3) * 7919) % 1000) / 1000;
    const x = w * ((r * 3.7 + t * 0.12 * (i % 2 ? 1 : -1) + 1) % 1), y = h * ((r * 9.1 + t * 0.08 + 1) % 1);
    ctx.fillStyle = `rgba(255,255,255,${0.06 + (i % 3) * 0.04})`;
    ctx.beginPath(); ctx.arc(x, y, w * (0.05 + r * 0.16), 0, Math.PI * 2); ctx.fill();
  }
  let size = w * 0.11, rows;
  do { ctx.font = `800 ${size}px system-ui, sans-serif`; rows = lines(ctx, text, w * 0.82); size -= 4; }
  while (size > 24 && (rows.length * size * 1.3 > h * 0.6 || rows.some((r) => ctx.measureText(r).width > w * 0.86)));
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#fff';
  ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 18;
  rows.forEach((row, i) => {
    const appear = Math.max(0, Math.min(1, (t * 1.6 - i / rows.length) * 4));
    ctx.globalAlpha = appear;
    ctx.fillText(row, w / 2, h / 2 + (i - (rows.length - 1) / 2) * size * 1.3 + (1 - appear) * 60);
  });
  ctx.globalAlpha = 1; ctx.shadowBlur = 0;
}

const canvasOf = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const seedOf = (text) => [...text].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 100003, 7);

export function makePicture(text, style) {
  const canvas = canvasOf(1080, 1350);
  paint(canvas.getContext('2d'), 1080, 1350, text, style, 1, seedOf(text));
  return new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(new File([b], 'made.jpg', { type: 'image/jpeg' })) : no(new Error('Could not draw the picture'))), 'image/jpeg', 0.92));
}

export function makeVideo(text, style, onProgress, seconds = 6) {
  const canvas = canvasOf(720, 1280);
  const ctx = canvas.getContext('2d');
  const type = ['video/mp4', 'video/webm;codecs=vp8', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
  return new Promise((ok, no) => {
    if (!type) return no(new Error('This browser cannot make videos. Make a picture instead.'));
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: type, videoBitsPerSecond: 3_000_000 });
    const parts = [];
    recorder.ondataavailable = (e) => e.data.size && parts.push(e.data);
    recorder.onerror = () => no(new Error('Could not record the video'));
    recorder.onstop = () => {
      const mp4 = type.startsWith('video/mp4');
      ok(new File(parts, mp4 ? 'made.mp4' : 'made.webm', { type: mp4 ? 'video/mp4' : 'video/webm' }));
    };
    const started = performance.now(), seed = seedOf(text);
    const frame = () => {
      const t = Math.min(1, (performance.now() - started) / (seconds * 1000));
      paint(ctx, 720, 1280, text, style, t, seed);
      onProgress(t);
      if (t < 1) requestAnimationFrame(frame); else recorder.stop();
    };
    paint(ctx, 720, 1280, text, style, 0, seed);
    recorder.start(500);
    requestAnimationFrame(frame);
  });
}
