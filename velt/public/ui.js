// Shared DOM helpers. User content only ever goes in as text nodes, never as HTML.
export function el(tag, attrs = {}, ...children) {
  const svg = ['svg', 'path', 'rect', 'line', 'text', 'g'].includes(tag);
  const node = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'class') node.setAttribute('class', v);
    else if (['value', 'checked', 'muted', 'selected'].includes(k)) node[k] = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) node.append(c instanceof Node ? c : String(c));
  return node;
}

export async function api(method, url, body) {
  const init = { method, headers: { 'X-Velt': '1' }, credentials: 'same-origin' };
  if (body instanceof Blob) init.body = body;
  else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
  return data;
}

export function toast(message) {
  const box = document.getElementById('toast');
  box.textContent = message;
  box.classList.add('show');
  clearTimeout(box.timer);
  box.timer = setTimeout(() => box.classList.remove('show'), 4000);
}

/** Wraps a handler so failures are shown to the person instead of vanishing. */
export const act = (fn) => async (event) => {
  event?.preventDefault?.();
  const button = event?.submitter || (event?.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null);
  if (button) button.disabled = true;
  try {
    await fn(event);
  } catch (err) {
    toast(err.message);
  } finally {
    if (button) button.disabled = false;
  }
};

export const usd = (c) => `${c < 0 ? '-' : ''}$${(Math.trunc(Math.abs(c) / 100)).toLocaleString('en-US')}.${String(Math.abs(c) % 100).padStart(2, '0')}`;
export const when = (ms) => (ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');

export const field = (label, input) => el('label', { class: 'field' }, el('span', {}, label), input);

export function table(head, rows, empty = 'Nothing here yet.') {
  if (!rows.length) return el('p', { class: 'muted' }, empty);
  return el('div', { class: 'scroll' }, el('table', {},
    el('thead', {}, el('tr', {}, head.map((h) => el('th', {}, h)))),
    el('tbody', {}, rows.map((r) => el('tr', {}, r.map((c) => el('td', {}, c)))))));
}

/** Modal form. fields: [{name,label,type,options,value,required}] -> resolves with values or null. */
export function ask(title, fields, submit = 'Confirm') {
  return new Promise((resolve) => {
    const inputs = {};
    const dialog = el('dialog', {});
    const close = (v) => { dialog.close(); dialog.remove(); resolve(v); };
    const form = el('form', { onsubmit: (e) => {
      e.preventDefault();
      close(Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.type === 'checkbox' ? i.checked : i.value])));
    } }, el('h3', {}, title), fields.map((f) => {
      const input = f.options
        ? el('select', {}, f.options.map((o) => el('option', { value: o }, o)))
        : f.type === 'textarea' ? el('textarea', { rows: 3, maxlength: 2000 }) : el('input', { type: f.type || 'text' });
      if (f.value !== undefined) input.value = f.value;
      if (f.required) input.required = true;
      inputs[f.name] = input;
      return field(f.label, input);
    }), el('div', { class: 'row end' }, el('button', { type: 'button', class: 'ghost', onclick: () => close(null) }, 'Cancel'), el('button', { type: 'submit' }, submit)));
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(null); });
    dialog.append(form);
    document.body.append(dialog);
    dialog.showModal();
  });
}

const METRICS = { followers: 'Followers (net per day)', views: 'Views', likes: 'Likes (net)', dislikes: 'Dislikes (net)', comments: 'Comments (net)', earnings: 'Earnings (USD)' };

function chart(days, values, format) {
  const W = 320, H = 120, L = 4, R = 4, T = 8, B = 16;
  const max = Math.max(0, ...values), min = Math.min(0, ...values);
  const span = max - min || 1;
  const y = (v) => T + ((max - v) / span) * (H - T - B);
  const step = (W - L - R) / values.length;
  const width = Math.max(1, Math.min(24, step - 2));
  const zero = y(0);
  const tip = el('div', { class: 'tip', hidden: true });
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Daily values, ${days[0]} to ${days.at(-1)}` },
    el('line', { x1: L, x2: W - R, y1: zero, y2: zero, class: 'axis' }),
    values.map((v, i) => {
      if (!v) return null;
      const x = L + i * step + (step - width) / 2;
      const h = Math.max(1, Math.abs(y(v) - zero));
      const r = Math.min(4, width / 2, h);
      const d = v > 0
        ? `M${x} ${zero}v${-(h - r)}q0 ${-r} ${r} ${-r}h${width - 2 * r}q${r} 0 ${r} ${r}v${h - r}z`
        : `M${x} ${zero}v${h - r}q0 ${r} ${r} ${r}h${width - 2 * r}q${r} 0 ${r} ${-r}v${-(h - r)}z`;
      return el('path', { d, class: 'bar' });
    }),
    el('text', { x: L, y: H - 3, class: 'lbl' }, days[0].slice(5)),
    el('text', { x: W - R, y: H - 3, class: 'lbl', 'text-anchor': 'end' }, days.at(-1).slice(5)),
    max ? el('text', { x: W - R, y: T + 3, class: 'lbl', 'text-anchor': 'end' }, format(max)) : null,
    values.map((v, i) => el('rect', {
      x: L + i * step, y: 0, width: step, height: H, fill: 'transparent',
      onpointerenter: () => { tip.textContent = `${days[i]} · ${format(v)}`; tip.hidden = false; },
      onpointerleave: () => { tip.hidden = true; },
    })));
  return el('div', { class: 'chart' }, svg, tip);
}

/** Studio graphs, drawn only from the numbers the server computed from stored events. */
export function graphs(data) {
  const fmt = (k) => (v) => (k === 'earnings' ? usd(v) : String(v));
  return el('div', {},
    el('div', { class: 'cards' }, Object.entries(METRICS).map(([k, label]) => el('section', { class: 'card' },
      el('h3', {}, label),
      el('div', { class: 'big' }, fmt(k)(data.totals[k])),
      el('div', { class: 'muted small' }, `all-time total · ${fmt(k)(data.series[k].reduce((a, b) => a + b, 0))} in last ${data.range} days`),
      chart(data.days, data.series[k], fmt(k))))),
    el('details', {}, el('summary', {}, 'Show as table (days are UTC)'),
      table(['Day', ...Object.values(METRICS)], data.days.map((d, i) => [d, ...Object.keys(METRICS).map((k) => fmt(k)(data.series[k][i]))]).reverse())));
}
