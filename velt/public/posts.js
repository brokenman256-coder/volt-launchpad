// Home posts, photo carousels, stories, sharing and the create screen.
import { el, api, toast, act, field, ask, icon, rich, ago } from './ui.js';

let app; // shared helpers from app.js
export const setup = (context) => { app = context; };

/* ---------- shared pieces ---------- */

/** Counts a view once the viewer has really watched (2s, or most of a very short clip). */
export function watchViews(player, video, onCount) {
  let watched = 0, last = null, counted = false, length = 0, told = 0;
  // How much was watched, sent when playback stops. It only tunes this person's own feed.
  player.addEventListener('pause', () => {
    if (!app.state().me || video.mine || !length || watched < 0.3 || watched - told < 0.3) return;
    told = watched;
    api('POST', `/api/videos/${video.id}/watch`, { ratio: Math.min(1, watched / length) }).catch(() => {});
  });
  player.addEventListener('timeupdate', () => {
    if (Number.isFinite(player.duration)) length = player.duration;
    if (last !== null && player.currentTime > last) watched += player.currentTime - last;
    last = player.currentTime;
    if (counted || !app.state().me || video.kind !== 'video' || watched < Math.min(2, (player.duration || 2) * 0.8)) return;
    counted = true;
    api('POST', `/api/videos/${video.id}/view`, {}).then((r) => onCount(r.views)).catch(() => {});
  });
}

export async function notInterested(video) {
  if (app.needLogin()) return;
  await api('PUT', `/api/videos/${video.id}/not-interested`, {});
  toast('You will see less like this');
}

/** Seek bar and speed button for videos. */
export function controls(player) {
  const seek = el('input', { type: 'range', min: 0, max: 1000, value: 0, 'aria-label': 'Seek' });
  const rates = [1, 1.5, 2, 0.5];
  const speed = el('button', { class: 'speed', 'aria-label': 'Playback speed', onclick: () => {
    player.playbackRate = rates[(rates.indexOf(player.playbackRate) + 1) % rates.length];
    speed.textContent = `${player.playbackRate}×`;
  } }, '1×');
  player.addEventListener('timeupdate', () => { if (player.duration && document.activeElement !== seek) seek.value = (player.currentTime / player.duration) * 1000; });
  seek.addEventListener('input', () => { if (player.duration) player.currentTime = (seek.value / 1000) * player.duration; });
  seek.addEventListener('change', () => seek.blur());
  return el('div', { class: 'controls' }, seek, speed);
}

export function pollBox(video) {
  const box = el('div', { class: 'poll' });
  const paint = () => {
    const { options, mine } = video.poll;
    const total = options.reduce((n, o) => n + (o.votes || 0), 0);
    box.replaceChildren(...options.map((o, i) => {
      const percent = o.votes === null ? null : total ? Math.round((o.votes / total) * 100) : 0;
      const fill = el('i', {});
      fill.style.width = `${percent || 0}%`;
      return el('button', { type: 'button', class: mine === i ? 'on' : '', onclick: act(async () => {
        if (app.needLogin()) return;
        video.poll = (await api('PUT', `/api/videos/${video.id}/vote`, { choice: i })).poll;
        paint();
      }) }, fill, el('span', {}, o.text), percent === null ? null : el('b', {}, `${percent}%`));
    }));
  };
  paint();
  return box;
}

const MOOD_ICONS = { fire: '🔥', lol: '😂', wow: '🤯', aww: '🥹' };
export const topMood = (video) => Object.entries(video.moods || {}).sort((a, b) => b[1] - a[1]).map(([m]) => MOOD_ICONS[m])[0] || '';

/** After a like, offer a mood for a few seconds. */
export function moodPicker(video, host, done) {
  host.querySelector('.moods')?.remove();
  if (video.myReaction !== 'like') return;
  const strip = el('div', { class: 'moods' }, Object.entries(MOOD_ICONS).map(([mood, face]) => el('button', { 'aria-label': `Mood ${mood}`, class: video.myMood === mood ? 'on' : '', onclick: act(async () => {
    Object.assign(video, await api('PUT', `/api/videos/${video.id}/reaction`, { kind: 'like', mood }));
    strip.remove(); done();
  }) }, face)));
  host.append(strip);
  setTimeout(() => strip.remove(), 5000);
}

const stamp = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
export { stamp };

/** Moment comments float over the video when playback reaches them. */
export function moments(player, video, host) {
  const layer = el('div', { class: 'moments', 'aria-live': 'polite' });
  host.append(layer);
  let list = null, shown = '';
  video.now = () => Math.floor(player.currentTime * 1000);
  video.reloadMoments = async () => {
    const { comments } = await api('GET', `/api/videos/${video.id}/comments`);
    list = comments.filter((c) => c.atMs !== null);
    shown = null;
  };
  player.addEventListener('play', () => { if (!list && video.comments) video.reloadMoments().catch(() => {}); });
  player.addEventListener('timeupdate', () => {
    const t = player.currentTime * 1000;
    const near = (list || []).filter((c) => t >= c.atMs && t < c.atMs + 3000).slice(-3);
    const key = near.map((c) => c.id).join();
    if (key === shown) return;
    shown = key;
    layer.replaceChildren(...near.map((c) => el('div', {}, el('strong', {}, c.user.username), ' ', c.body)));
  });
}

/** What a viewer sees instead of a locked post or an unopened capsule. */
export function lockPanel(video, onOpen) {
  const capsule = video.lock === 'capsule';
  return el('div', { class: 'locked' }, el('div', { class: 'big' }, capsule ? '⏳' : '🔒'),
    el('strong', {}, capsule ? 'Time capsule' : 'Locked post'),
    el('p', {}, capsule ? `Opens ${new Date(video.opensAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}${video.price ? `, then $${(video.price / 100).toFixed(2)}` : ''}` : `by ${video.creator.username}`),
    capsule ? null : el('button', { onclick: act(async () => {
      if (app.needLogin()) return;
      if (!(await ask(`Unlock for $${(video.price / 100).toFixed(2)} from your wallet?`, [], 'Unlock'))) return;
      const r = await api('POST', `/api/videos/${video.id}/unlock`, {});
      toast('Unlocked'); onOpen(r.video);
    }) }, `Unlock for $${(video.price / 100).toFixed(2)}`));
}

/** Single tap runs onTap; double tap likes (never unlikes) with a heart burst. */
export function tapZone(node, onTap, onDouble) {
  let timer = null;
  node.addEventListener('click', () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
      const burst = el('span', { class: 'burst' }, icon('spark'));
      node.parentElement.append(burst);
      setTimeout(() => burst.remove(), 800);
      onDouble();
    } else timer = setTimeout(() => { timer = null; onTap?.(); }, 250);
  });
}

export function saveButton(video, cls = 'rail') {
  const button = el('button', { class: `${cls} save`, 'aria-label': 'Save', onclick: act(async () => {
    if (app.needLogin()) return;
    Object.assign(video, await api('PUT', `/api/videos/${video.id}/save`, { saved: !video.saved }));
    button.classList.toggle('active', video.saved);
    toast(video.saved ? 'Saved' : 'Removed from saved');
  }) }, icon('bookmark'));
  button.classList.toggle('active', video.saved);
  return button;
}

/** Send a post to someone in a direct message, or copy its link. */
export async function share(video) {
  if (app.needLogin()) return;
  const me = app.state().me;
  const [{ chats }, { users }] = await Promise.all([api('GET', '/api/chats'), api('GET', `/api/users/${me.username}/following`)]);
  const people = new Map([...chats.map((c) => c.user), ...users].map((u) => [u.username, u]));
  const dialog = el('dialog', { class: 'sheet' });
  const close = () => { dialog.close(); dialog.remove(); };
  const send = (name) => act(async () => {
    await api('POST', `/api/chats/${encodeURIComponent(name)}`, { videoId: video.id, body: '' });
    close(); toast(`Sent to @${name}`);
  });
  const other = el('input', { placeholder: 'Or type a username', maxlength: 24 });
  dialog.append(
    el('div', { class: 'row' }, el('h3', { class: 'grow' }, 'Share'), el('button', { class: 'ghost', onclick: close }, 'Close')),
    el('div', { class: 'list' }, [...people.values()].map((u) => el('div', { class: 'row item' }, app.avatar(u, 36), el('span', { class: 'grow' }, u.username), el('button', { onclick: send(u.username) }, 'Send')))),
    el('form', { class: 'row', onsubmit: act(async () => send(other.value.replace(/^@/, ''))()) }, other, el('button', {}, 'Send')),
    el('button', { class: 'ghost', onclick: act(async () => {
      const link = `${location.origin}/#/v/${video.id}`;
      try { await navigator.clipboard.writeText(link); toast('Link copied'); } catch { await ask('Copy this link', [{ name: 'link', label: 'Link', value: link }], 'Done'); }
    }) }, 'Copy link'));
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dialog);
  dialog.showModal();
}

async function editCaption(video, target) {
  const v = await ask('Edit caption', [{ name: 'caption', label: 'Caption', type: 'textarea', value: video.caption }], 'Save');
  if (!v) return;
  Object.assign(video, await api('PATCH', `/api/videos/${video.id}`, v));
  target.replaceChildren(...rich(video.caption));
}

/** The "⋯" menu on a post: edit and delete for your own, report for anyone else's. */
export async function postMenu(video, captionNode, node) {
  if (app.needLogin()) return;
  if (!video.mine) return app.report('video', video.id);
  const v = await ask('Your post', [{ name: 'choice', label: 'What do you want to do?', options: ['Edit caption', 'Delete'] }], 'Continue');
  if (v?.choice === 'Edit caption') await editCaption(video, captionNode);
  else if (v?.choice === 'Delete' && (await ask('Delete this post?', [], 'Delete'))) {
    await api('DELETE', `/api/videos/${video.id}`);
    node.remove(); toast('Post deleted');
  }
}

function carousel(video, onLike) {
  const strip = el('div', { class: 'strip' }, video.images.map((src, i) => el('img', { src, alt: `Photo ${i + 1} from @${video.creator.username}`, loading: 'lazy' })));
  const dots = el('div', { class: 'dots' }, video.images.map((_, i) => el('i', { class: i ? '' : 'on' })));
  strip.addEventListener('scroll', () => {
    const at = Math.round(strip.scrollLeft / (strip.clientWidth || 1));
    [...dots.children].forEach((d, i) => d.classList.toggle('on', i === at));
  });
  tapZone(strip, null, onLike);
  const arrow = (dir, label) => el('button', { class: `arrow ${dir > 0 ? 'next' : 'prev'}`, 'aria-label': label, onclick: () => strip.scrollBy({ left: dir * strip.clientWidth, behavior: 'smooth' }) }, dir > 0 ? '›' : '‹');
  return el('div', { class: 'media' }, strip, video.images.length > 1 ? [arrow(-1, 'Previous photo'), arrow(1, 'Next photo'), dots] : null);
}

/* ---------- a post on the home feed ---------- */

export function postCard(video, watcher) {
  const likes = el('strong', {});
  const comments = el('button', { class: 'link' });
  const commentN = el('span', {}, video.comments);
  const paintCounts = () => {
    likes.textContent = `${topMood(video)} ${video.likes} ${video.likes === 1 ? 'like' : 'likes'} · ${video.dislikes} ${video.dislikes === 1 ? 'dislike' : 'dislikes'}`;
    comments.textContent = Number(commentN.textContent) ? `View all ${commentN.textContent} comments` : 'Add a comment…';
  };
  const likeB = el('button', { class: 'act like', 'aria-label': 'Like' }, icon('spark'));
  const dislikeB = el('button', { class: 'act dislike', 'aria-label': 'Dislike' }, icon('dislike'));
  const paint = () => {
    likeB.classList.toggle('active', video.myReaction === 'like');
    dislikeB.classList.toggle('active', video.myReaction === 'dislike');
    paintCounts();
  };
  const set = async (kind) => {
    if (app.needLogin()) return;
    Object.assign(video, await api('PUT', `/api/videos/${video.id}/reaction`, { kind }));
    paint();
    moodPicker(video, bar, paint);
  };
  let bar;
  likeB.addEventListener('click', act(() => set(video.myReaction === 'like' ? null : 'like')));
  dislikeB.addEventListener('click', act(() => set(video.myReaction === 'dislike' ? null : 'dislike')));
  const like = act(async () => { if (video.myReaction !== 'like') await set('like'); });
  const openComments = act(async () => app.comments(video, commentN, paintCounts));
  comments.addEventListener('click', openComments);

  let media, node;
  if (video.lock) media = el('div', { class: 'media' }, lockPanel(video, (open) => node.replaceWith(postCard({ ...open, suggested: false }, watcher))));
  else if (video.kind === 'photo') media = carousel(video, like);
  else {
    const player = el('video', { src: video.src, loop: true, playsinline: true, muted: true, preload: 'metadata' });
    player.addEventListener('error', () => { if (!player.dataset.fallback && video.src !== video.fallbackSrc) { player.dataset.fallback = 1; player.src = video.fallbackSrc; } });
    tapZone(player, () => { player.muted = !player.muted; if (player.paused) player.play(); }, like);
    watchViews(player, video, () => {});
    watcher.observe(player);
    media = el('div', { class: 'media' }, player);
    moments(player, video, media);
    media.append(controls(player));
  }
  const caption = el('span', {}, rich(video.caption));
  const follow = video.suggested && !video.following ? el('button', { class: 'link accent', onclick: act(async () => {
    if (app.needLogin()) return;
    const r = await api('POST', `/api/users/${video.creator.username}/follow`, {});
    follow.textContent = r.requested ? 'Requested' : 'Following';
    follow.disabled = true;
  }) }, 'Follow') : null;
  bar = el('div', { class: 'row bar' });
  node = el('article', { class: 'post' },
    video.why && !video.mine ? el('div', { class: 'why' }, icon('spark'), video.why) : null,
    el('header', { class: 'row' }, el('span', { class: 'ring' }, app.avatar(video.creator, 32)), app.userLink(video.creator, true),
      el('span', { class: 'muted small' }, `· ${ago(video.createdAt)}`), video.ai ? el('span', { class: 'tag' }, 'AI') : null, follow,
      el('span', { class: 'grow' }),
      el('button', { class: 'act', 'aria-label': 'Post options', onclick: act(() => postMenu(video, caption, node)) }, icon('dots'))),
    media,
    video.poll ? pollBox(video) : null,
    bar,
    el('div', { class: 'under' }, likes,
      video.caption || video.mine ? el('div', { class: 'caption' }, el('strong', {}, video.creator.username), ' ', caption) : null,
      video.kind === 'video' ? el('div', { class: 'muted small' }, `${video.views} views`) : null,
      comments));
  bar.append(likeB, el('button', { class: 'act', 'aria-label': 'Comments', onclick: openComments }, icon('comment')),
    el('button', { class: 'act', 'aria-label': 'Share', onclick: act(() => share(video)) }, icon('share')), dislikeB,
    el('span', { class: 'grow' }), saveButton(video, 'act'));
  paint();
  return node;
}

/* ---------- stories ---------- */

function viewStories(tray, startAt) {
  const dialog = el('dialog', { class: 'story' });
  let person = startAt, index = 0, timer = null, player = null;
  const stop = () => { clearTimeout(timer); player?.pause(); };
  const close = () => { stop(); dialog.close(); dialog.remove(); app.afterStory(); };
  const step = (dir) => {
    index += dir;
    if (index >= tray[person].stories.length) { person++; index = 0; }
    else if (index < 0) { person--; index = 0; }
    if (person < 0) { person = 0; index = 0; }
    if (!tray[person]) return close();
    show();
  };
  const show = () => {
    stop();
    const item = tray[person];
    const s = item.stories[index];
    if (!item.mine) api('POST', `/api/stories/${s.id}/seen`, {}).catch(() => {});
    s.seen = true;
    const fill = el('i', {});
    const run = (ms) => {
      fill.style.animationDuration = `${ms}ms`;
      fill.classList.add('running');
      clearTimeout(timer);
      timer = setTimeout(() => step(1), ms);
    };
    const hold = () => { stop(); fill.classList.add('held'); };
    let media;
    if (s.mime.startsWith('video/')) {
      player = el('video', { src: s.src, autoplay: true, playsinline: true });
      player.addEventListener('loadedmetadata', () => run((player.duration || 5) * 1000));
      player.addEventListener('error', () => run(3000));
      player.play().catch(() => { player.muted = true; player.play().catch(() => {}); });
      media = player;
    } else {
      player = null;
      media = el('img', { src: s.src, alt: `Story from @${item.user.username}` });
    }
    const reply = el('input', { placeholder: `Reply to ${item.user.username}…`, maxlength: 500, onfocus: hold });
    dialog.replaceChildren(
      el('div', { class: 'segments' }, item.stories.map((_, i) => el('b', { class: i < index ? 'done' : '' }, i === index ? fill : null))),
      el('header', { class: 'row' }, app.avatar(item.user, 32), el('strong', {}, item.user.username), el('span', { class: 'small' }, ago(s.createdAt)), s.ai ? el('span', { class: 'tag' }, 'AI') : null,
        el('span', { class: 'grow' }), el('button', { class: 'act', 'aria-label': 'Close story', onclick: close }, icon('close'))),
      el('div', { class: 'stage' }, media,
        el('button', { class: 'half left', 'aria-label': 'Previous story', onclick: () => step(-1) }),
        el('button', { class: 'half right', 'aria-label': 'Next story', onclick: () => step(1) }),
        s.caption ? el('p', {}, s.caption) : null),
      item.mine
        ? el('footer', { class: 'row' }, el('button', { class: 'ghost', onclick: act(async () => {
          hold();
          const { users } = await api('GET', `/api/stories/${s.id}/viewers`);
          await ask(`Seen by ${users.length}: ${users.map((u) => '@' + u.username).join(', ') || 'no one yet'}`, [], 'OK');
          show();
        }) }, 'Seen by'), el('span', { class: 'grow' }), el('button', { class: 'ghost', onclick: act(async () => {
          hold();
          await api('DELETE', `/api/videos/${s.id}`);
          toast('Story deleted'); close();
        }) }, 'Delete'))
        : el('footer', {}, el('form', { class: 'row', onsubmit: act(async () => {
          if (!reply.value.trim()) return;
          await api('POST', `/api/chats/${item.user.username}`, { videoId: s.id, body: reply.value });
          toast('Reply sent'); show();
        }) }, reply, el('button', { class: 'act', 'aria-label': 'Send reply' }, icon('inbox')),
          el('button', { type: 'button', class: 'act', 'aria-label': 'Report story', onclick: act(async () => { hold(); await app.report('video', s.id); show(); }) }, icon('flag')))));
    if (!player) run(5000);
  };
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dialog);
  app.onLeave(() => { stop(); dialog.remove(); });
  dialog.showModal();
  show();
}

export async function openStories(name) {
  const item = await api('GET', `/api/stories/${encodeURIComponent(name)}`);
  viewStories([item], 0);
}

export async function storyTray() {
  if (!app.state().me) return null;
  const { tray } = await api('GET', '/api/stories');
  const me = app.state().me;
  const bubble = (user, cls, label, onclick) => el('button', { class: 'bubble-story', onclick }, el('span', { class: `ring ${cls}` }, app.avatar(user, 58)), el('small', {}, label));
  const mine = tray.find((t) => t.mine);
  return el('div', { class: 'tray' },
    bubble(me, mine ? '' : 'none', 'Your story', mine ? () => viewStories(tray, tray.indexOf(mine)) : () => app.go('#/upload/story')),
    tray.filter((t) => !t.mine).map((t) => bubble(t.user, t.unseen ? '' : 'seen', t.user.username, () => viewStories(tray, tray.indexOf(t)))));
}

/* ---------- create: photo post, reel, story ---------- */

const FILTERS = { Original: 'none', Bright: 'brightness(1.12) saturate(1.1)', Warm: 'sepia(.25) saturate(1.3)', Cool: 'hue-rotate(12deg) saturate(1.1)', Mono: 'grayscale(1)', Fade: 'contrast(.85) brightness(1.1)', Punch: 'contrast(1.2) saturate(1.35)' };
// Some browsers (older Safari) cannot apply canvas filters; then the picker is not offered.
const canFilter = 'filter' in CanvasRenderingContext2D.prototype;

/** Redraws a photo at most 1440px wide: applies the filter and drops camera metadata such as location. */
async function preparePhoto(file, filter) {
  if (file.type === 'image/gif') return file;
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, 1440 / Math.max(bitmap.width, bitmap.height));
  const canvas = el('canvas', { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
  const ctx = canvas.getContext('2d');
  if (canFilter) ctx.filter = filter;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('Could not read that photo'))), 'image/jpeg', 0.9));
}

function send(url, method, body, headers, onProgress) {
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest();
    x.open(method, url);
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => {
      let data = {};
      try { data = JSON.parse(x.responseText); } catch {}
      if (x.status >= 200 && x.status < 300) ok(data); else no(new Error(data.error || `Upload failed (${x.status})`));
    };
    x.onerror = () => no(new Error('Upload failed: network error'));
    x.send(body);
  });
}

export function createPage(kind = 'photo') {
  const state = app.state();
  const KINDS = { photo: 'Post', video: 'Video', story: 'Story' };
  if (!KINDS[kind]) kind = 'photo';
  const accept = { photo: 'image/png,image/jpeg,image/gif,image/webp', video: 'video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov', story: 'image/png,image/jpeg,image/gif,image/webp,video/mp4,video/webm,video/quicktime' }[kind];
  const file = el('input', { type: 'file', accept, required: true, multiple: kind === 'photo' });
  const caption = el('textarea', { rows: 3, maxlength: kind === 'story' ? 200 : 500, placeholder: 'Write a caption… use #tags and @names' });
  const ai = el('input', { type: 'checkbox' });
  const price = el('input', { inputmode: 'decimal', placeholder: 'Free' });
  const opens = el('input', { type: 'datetime-local' });
  const filter = el('select', {}, Object.keys(FILTERS).map((f) => el('option', { value: f }, f)));
  const preview = el('div', { class: 'previews' });
  const choices = [1, 2, 3, 4].map((n) => el('input', { maxlength: 40, placeholder: `Choice ${n}${n > 2 ? ' (optional)' : ''}`, 'aria-label': `Poll choice ${n}` }));
  const paint = () => {
    preview.replaceChildren(...[...file.files].slice(0, 10).map((f) => {
      const src = URL.createObjectURL(f);
      const node = f.type.startsWith('video/') ? el('video', { src, muted: true, playsinline: true }) : el('img', { src, alt: 'Selected photo' });
      if (node.tagName === 'IMG') node.style.filter = FILTERS[filter.value];
      return node;
    }));
  };
  file.addEventListener('change', paint);
  filter.addEventListener('change', paint);
  const bar = el('progress', { max: 1, value: 0, hidden: true });
  const status = el('p', { class: 'muted' });
  const progress = (p) => { bar.value = p; };
  const headers = { 'X-Velt': '1' };

  app.page('Create',
    el('div', { class: 'segmented' }, Object.entries(KINDS).map(([k, label]) => el('a', { href: `#/upload/${k}`, class: k === kind ? 'on' : '' }, label))),
    el('form', { class: 'card narrow', onsubmit: act(async () => {
      const files = [...file.files];
      if (files.length > 10) throw new Error('A post can hold 10 photos');
      const first = files[0];
      const isImage = first.type.startsWith('image/');
      const prepared = isImage ? await Promise.all(files.map((f) => preparePhoto(f, FILTERS[filter.value]))) : files;
      const total = prepared.reduce((n, f) => n + f.size, 0);
      if (total > state.maxUploadMb * 1024 * 1024) throw new Error(`Files can be at most ${state.maxUploadMb} MB`);
      const filename = isImage && first.type !== 'image/gif' ? 'photo.jpg' : first.name;
      const { id } = await api('POST', '/api/uploads', { kind, caption: caption.value, isAi: ai.checked, size: total, filename,
        poll: choices.some((c) => c.value.trim()) ? choices.map((c) => c.value.trim()).filter(Boolean) : undefined,
        price: price.value.trim() || undefined, opensAt: opens.value ? new Date(opens.value).getTime() : undefined });
      bar.hidden = false; status.textContent = 'Uploading…';
      if (kind === 'photo') {
        for (const [i, blob] of prepared.entries()) await send(`/api/uploads/${id}/photo`, 'PUT', blob, headers, (p) => progress((i + p) / prepared.length));
        await api('POST', `/api/uploads/${id}/publish`, {});
      } else {
        const done = await send(`/api/uploads/${id}/file`, 'PUT', prepared[0], headers, progress);
        const cf = done.cloudflare;
        if (cf) {
          status.textContent = 'Saved. Copying to Cloudflare…'; bar.value = 0;
          try {
            if (cf.kind === 'stream') {
              const form = new FormData(); form.append('file', first);
              await send(cf.url, 'POST', form, {}, progress);
            } else await send(cf.url, 'PUT', first, { 'Content-Type': cf.contentType }, progress);
            await api('POST', `/api/videos/${id}/cloudflare-complete`, {});
          } catch (err) { toast(`Cloudflare copy failed, playing the local copy. ${err.message}`); }
        }
      }
      toast(kind === 'story' ? 'Added to your story' : 'Posted');
      app.go(kind === 'story' ? '#/' : `#/v/${id}`);
    }) },
      field(kind === 'photo' ? 'Photos (up to 10)' : kind === 'video' ? `Video (mp4, webm or mov, up to ${state.maxVideoSeconds} seconds and ${state.maxUploadMb} MB)` : 'Photo or video (up to 60 seconds). Disappears after 24 hours.', file),
      preview,
      kind !== 'video' && canFilter ? field('Filter (photos)', filter) : null,
      field('Caption', caption),
      kind === 'story' ? null : el('details', {}, el('summary', {}, 'Add a poll (optional)'), choices.map((c) => el('div', { class: 'field' }, c))),
      kind === 'story' ? null : el('details', {}, el('summary', {}, 'Lock it (optional)'),
        field('Price in dollars to unlock', price), field('Time capsule: keep sealed until', opens)),
      el('label', { class: 'check' }, ai, kind === 'video' ? 'AI video (shows a small label)' : 'Made with AI (shows a small label)'),
      bar, status, el('button', {}, 'Share')));
}

