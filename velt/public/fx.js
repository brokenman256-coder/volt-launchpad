// Visual effects: a living WebGL aurora behind the app, 3D tilt on cards, and like particles.
// All of it is decoration: it does nothing for people who ask for reduced motion, and the site works without it.
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const dark = matchMedia('(prefers-color-scheme: dark)');

const VERT = 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }';
const FRAG = `precision mediump float;
uniform vec2 size, mouse; uniform float time, night;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+1.0), f.x), f.y); }
float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { v += a*noise(p); p = p*2.03 + 7.1; a *= 0.5; } return v; }
void main(){
  vec2 uv = gl_FragCoord.xy / size;
  vec2 p = uv * vec2(size.x / size.y, 1.0) * 1.6 + (mouse - 0.5) * 0.25;
  float t = time * 0.05;
  vec2 q = vec2(fbm(p + t), fbm(p - t + 5.2));
  float n = fbm(p + q * 1.8 + vec2(t * 1.5, -t));
  vec3 base = mix(vec3(0.965, 0.953, 0.933), vec3(0.063, 0.055, 0.110), night);
  vec3 teal = vec3(0.07, 0.72, 0.65), violet = vec3(0.49, 0.36, 0.94), coral = vec3(1.0, 0.42, 0.37);
  vec3 ink = mix(teal, violet, smoothstep(0.3, 0.7, q.x));
  ink = mix(ink, coral, smoothstep(0.45, 0.8, q.y));
  float ribbon = smoothstep(0.38, 0.75, n);
  float glow = pow(1.0 - abs(n - 0.55) * 2.0, 6.0);
  vec3 colour = mix(base, ink, ribbon * mix(0.26, 0.36, night) + glow * 0.10);
  gl_FragColor = vec4(colour, 1.0);
}`;

function aurora() {
  const canvas = document.createElement('canvas');
  canvas.id = 'aurora';
  canvas.setAttribute('aria-hidden', 'true');
  const gl = canvas.getContext('webgl', { antialias: false, powerPreference: 'low-power' });
  if (!gl) return;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const at = gl.getAttribLocation(program, 'p');
  gl.enableVertexAttribArray(at);
  gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
  const u = Object.fromEntries(['size', 'mouse', 'time', 'night'].map((n) => [n, gl.getUniformLocation(program, n)]));
  document.body.prepend(canvas);
  document.body.classList.add('aurora');

  let mouse = [0.5, 0.5], last = 0;
  addEventListener('pointermove', (e) => { mouse = [e.clientX / innerWidth, 1 - e.clientY / innerHeight]; }, { passive: true });
  const draw = (ms) => {
    // Drawn small and stretched, 24 times a second: soft shapes lose nothing and phones stay cool.
    const w = Math.ceil(innerWidth * 0.3), h = Math.ceil(innerHeight * 0.3);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); }
    gl.uniform2f(u.size, w, h);
    gl.uniform2f(u.mouse, ...mouse);
    gl.uniform1f(u.time, ms / 1000);
    gl.uniform1f(u.night, dark.matches ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const tick = (ms) => {
    // Video screens cover the background, so nothing is drawn there.
    if (ms - last > 41 && !document.body.classList.contains('reels')) { last = ms; draw(ms); }
    if (!calm.matches) requestAnimationFrame(tick);
  };
  draw(0);
  requestAnimationFrame(tick);
}

/** Cards lean toward the pointer (mouse only). */
function tilt() {
  if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  let current = null;
  const rest = () => { if (current) current.style.transform = ''; current = null; };
  addEventListener('pointermove', (e) => {
    const card = calm.matches ? null : e.target.closest?.('.grid a, a.card, .charts .card, .auth .hero');
    if (card !== current) rest();
    if (!card) return;
    current = card;
    const r = card.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
    card.style.transform = `perspective(800px) rotateY(${x * 8}deg) rotateX(${-y * 8}deg) translateZ(6px)`;
  }, { passive: true });
  document.addEventListener('pointerleave', rest);
}

/** A shower of sparks from wherever a like was given. */
export function sparks(x, y) {
  if (calm.matches) return;
  const colours = ['#22d3c5', '#8b5cf6', '#ff6b5e', '#ffd166'];
  for (let i = 0; i < 22; i++) {
    const bit = document.createElement('i');
    bit.className = 'spark-bit';
    bit.style.cssText = `left:${x}px;top:${y}px;background:${colours[i % 4]}`;
    document.body.append(bit);
    const angle = (i / 22) * Math.PI * 2, far = 40 + Math.random() * 70, size = 0.5 + Math.random();
    bit.animate([{ transform: `translate(-50%,-50%) scale(${size})`, opacity: 1 },
      { transform: `translate(${Math.cos(angle) * far - 4}px,${Math.sin(angle) * far + 30}px) rotate(${far * 4}deg) scale(0)`, opacity: 0 }],
    { duration: 600 + Math.random() * 400, easing: 'cubic-bezier(.15,.7,.3,1)' }).onfinish = () => bit.remove();
  }
}

export function start() {
  aurora();
  tilt();
  addEventListener('click', (e) => {
    const like = e.target.closest?.('button.like');
    if (like && !like.classList.contains('active')) sparks(e.clientX, e.clientY);
  }, true);
}
