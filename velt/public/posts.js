import { sparks } from './fx.js';
// Home posts, photo carousels, stories, sharing and the create screen.
import { el, api, toast, act, field, ask, icon, rich, ago } from './ui.js';
import { STYLE_NAMES, canAnimate, makePicture, makeVideo } from './maker.js';

let app; // shared helpers from app.js
export const setup = (context) => { app = context; };

/* ---------- shared pieces ---------- */

/** Counts a view once the viewer has really watched (2s, or most of a very short clip). */
export function watchViews(player, video, onCount) {
  let watched = 0, last = null, counted = false, length = 0, told = 0, startedAt = 0, dwell = 0;
  player.addEventListener('play', () => { startedAt = Date.now(); });
  // How much was watched, sent when playback stops. It only tunes this person's own feed.
  player.addEventListener('pause', () => {
    if (startedAt) dwell += Date.now() - startedAt;
    startedAt = 0;
    if (!app.state().me || video.mine || !length || watched < 0.3 || watched - told < 0.3) return;
    told = watched;
    api('POST', `/api/videos/${video.id}/watch`, { ratio: Math.min(1, watched / length), dwellMs: dwell }).catch(() => {});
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

/** A view counts when at least half the ad has been on screen for a second. */
function countAd(node, ad) {
  let timer = null;
  const watch = new IntersectionObserver((entries) => {
    clearTimeout(timer);
    if (entries[0].isIntersecting) timer = setTimeout(() => { watch.disconnect(); api('POST', `/api/ads/${ad.id}/view`, {}).catch(() => {}); }, 1000);
  }, { threshold: 0.5 });
  watch.observe(node);
}
const adMedia = (ad) => (ad.mime.startsWith('video/') ? el('video', { src: ad.src, muted: true, loop: true, playsinline: true, autoplay: true }) : el('img', { src: ad.src, alt: ad.headline }));
const adLink = (ad) => (ad.link ? el('a', { class: 'button', href: ad.link, target: '_blank', rel: 'noopener noreferrer nofollow sponsored', onclick: () => api('POST', `/api/ads/${ad.id}/click`, {}).catch(() => {}) }, 'Learn more') : null);
const hideAd = (ad, node) => el('button', { class: 'link', onclick: act(async () => {
  if (app.needLogin()) return;
  const v = await ask('Hide this ad', [{ name: 'reason', label: 'Why?', options: ['Not interested', 'Seen too often', 'Offensive', 'Looks like a scam'] }], 'Hide');
  if (!v) return;
  await api('POST', `/api/ads/${ad.id}/hide`, v);
  node.remove(); toast('You will not see this ad again');
}) }, 'Hide ad');

export function adCard(ad) {
  const node = el('article', { class: 'post sponsored' });
  node.append(el('header', { class: 'row' }, el('strong', {}, ad.advertiser), el('span', { class: 'tag' }, 'Sponsored'), el('span', { class: 'grow' }), hideAd(ad, node)),
    el('div', { class: 'media' }, adMedia(ad)), el('div', { class: 'row ad-foot' }, el('span', { class: 'grow' }, ad.headline), adLink(ad) || ''));
  countAd(node, ad);
  return node;
}

export function adSlide(ad) {
  const node = el('article', { class: 'slide sponsored' });
  node.append(el('div', { class: 'frame' }, adMedia(ad), el('div', { class: 'meta' },
    el('div', { class: 'row' }, el('strong', {}, ad.advertiser), el('span', { class: 'tag' }, 'Sponsored'), hideAd(ad, node)),
    el('p', {}, ad.headline), adLink(ad) || '')));
  countAd(node, ad);
  return node;
}

/** How long a photo stayed on screen. */
function watchPhoto(node, video) {
  let since = 0, total = 0;
  const watch = new IntersectionObserver((entries) => {
    if (entries[0].isIntersecting) { since = Date.now(); return; }
    if (!since) return;
    const spent = Date.now() - since;
    since = 0; total += spent;
    if (spent > 800 && app.state().me && !video.mine) api('POST', `/api/videos/${video.id}/watch`, { ratio: Math.min(1, total / 8000), dwellMs: total }).catch(() => {});
    if (!node.isConnected) watch.disconnect();
  }, { threshold: 0.6 });
  watch.observe(node);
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
      const box = node.getBoundingClientRect();
      sparks(box.left + box.width / 2, box.top + box.height / 2);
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
  }) }, icon('bookmark'), el('small', {}, 'Save'));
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
  const likeB = el('button', { class: 'act like', 'aria-label': 'Like' }, icon('spark'), el('small', {}, 'Like'));
  const dislikeB = el('button', { class: 'act dislike', 'aria-label': 'Dislike' }, icon('dislike'), el('small', {}, 'Dislike'));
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
  else if (video.kind === 'photo') { media = carousel(video, like); watchPhoto(media, video); }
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
  bar.append(likeB, el('button', { class: 'act', 'aria-label': 'Comments', onclick: openComments }, icon('comment'), el('small', {}, 'Comment')),
    el('button', { class: 'act', 'aria-label': 'Share', onclick: act(() => share(video)) }, icon('share'), el('small', {}, 'Share')), dislikeB,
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

const IMAGE_TYPES = 'image/png,image/jpeg,image/gif,image/webp';
const VIDEO_TYPES = 'video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov';
const isVideo = (f) => f.type.startsWith('video/') || /\.(mp4|webm|mov)$/i.test(f.name);

/** Seconds in a chosen video, or 0 when the browser cannot read it (the server checks again). */
const secondsOf = (file) => new Promise((done) => {
  const probe = document.createElement('video');
  const url = URL.createObjectURL(file);
  const finish = (n) => { URL.revokeObjectURL(url); done(Number.isFinite(n) ? n : 0); };
  probe.preload = 'metadata';
  probe.onloadedmetadata = () => finish(probe.duration);
  probe.onerror = () => finish(0);
  setTimeout(() => finish(0), 4000);
  probe.src = url;
});

/**
 * One screen for everything: pick first, and the app works out whether it is a photo post or a video.
 * Problems are reported the moment a file is picked, and nothing typed is lost if an upload fails.
 */
export function createPage(start) {
  const state = app.state();
  let files = [], look = 'Original', story = start === 'story', busy = false;
  const urls = new Map();
  const urlOf = (f) => urls.get(f) || urls.set(f, URL.createObjectURL(f)).get(f);
  app.onLeave(() => urls.forEach((u) => URL.revokeObjectURL(u)));
  const kindNow = () => (story ? 'story' : files.some(isVideo) ? 'video' : 'photo');

  const problem = el('p', { class: 'problem', role: 'alert', hidden: true });
  const say = (message) => { problem.textContent = message || ''; problem.hidden = !message; if (message) problem.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };

  async function add(picked) {
    say('');
    const list = [...picked];
    if (!list.length) return;
    const unknown = list.find((f) => !isVideo(f) && !IMAGE_TYPES.includes(f.type));
    if (unknown) return say(`"${unknown.name}" cannot be used. Choose a photo (JPG, PNG, GIF, WebP) or a video (MP4, WebM, MOV).`);
    const next = [...files, ...list];
    if (next.some(isVideo) && next.length > 1) return say('Choose one video, or up to 10 photos. Not both at once.');
    if (next.length > 10) return say('A post can hold up to 10 photos.');
    if (story && next.length > 1) return say('A story takes one photo or video.');
    const video = next.find(isVideo);
    if (video) {
      if (video.size > state.maxUploadMb * 1024 * 1024) return say(`This video is ${Math.ceil(video.size / 1048576)} MB. The limit is ${state.maxUploadMb} MB.`);
      const limit = story ? Math.min(60, state.maxVideoSeconds) : state.maxVideoSeconds;
      const seconds = await secondsOf(video);
      if (seconds > limit + 0.5) return say(`This video is ${Math.round(seconds)} seconds long. ${story ? 'A story' : 'A video'} can be ${limit} seconds at most.`);
    }
    files = next;
    draw();
  }

  const input = (cls, accept, extra) => el('input', { type: 'file', class: `hidden-file ${cls}`, accept, ...extra, onchange: (e) => { add(e.target.files); e.target.value = ''; } });
  const gallery = input('pick', `${IMAGE_TYPES},${VIDEO_TYPES}`, { multiple: true });
  const photoCamera = input('cam-photo', 'image/*', { capture: 'environment' });
  const videoCamera = input('cam-video', 'video/*', { capture: 'environment' });
  const more = input('more', IMAGE_TYPES, { multiple: true });
  const tile = (emoji, title, hint, target, main) => el('button', { type: 'button', class: `tile ${main ? 'main' : ''}`, onclick: () => target.click() },
    el('span', { class: 'emoji', 'aria-hidden': 'true' }, emoji), el('strong', {}, title), el('small', {}, hint));

  const words = el('textarea', { rows: 2, maxlength: 140, placeholder: 'Type your words. Example: Monday motivation', 'aria-label': 'Words for your design' });
  const style = el('select', { 'aria-label': 'Color style' }, STYLE_NAMES.map((n) => el('option', { value: n }, n)));
  const making = el('progress', { max: 1, value: 0, hidden: true });
  let drawing = false;
  const make = (video) => act(async () => {
    const value = words.value.trim();
    if (!value) return say('Type a few words first.');
    if (drawing) return;
    drawing = true; say('');
    try {
      making.hidden = !video;
      const file = video ? await makeVideo(value, style.value, (p) => { making.value = p; }) : await makePicture(value, style.value);
      if (!root.isConnected) return;
      await add([file]);
      if (files.length) { caption.value = value; count(); suggest(); }
    } finally { drawing = false; making.hidden = true; }
  });
  const maker = el('div', { class: 'maker' }, el('strong', {}, '✨ Make one for me'), el('small', { class: 'muted' }, 'No photo? Velt designs it from your words.'), words, style, making,
    el('div', { class: 'tiles' }, el('button', { type: 'button', onclick: make(false) }, 'Make a picture'), canAnimate() ? el('button', { type: 'button', class: 'ghost', onclick: make(true) }, 'Make a video') : null));

  const pickStep = el('div', { class: 'drop' },
    el('img', { src: '/art/empty-feed.svg', alt: '', width: 200 }),
    el('h2', {}, 'What do you want to share?'),
    tile('🖼️', 'Choose from your phone', 'Photos or a video', gallery, true),
    el('div', { class: 'tiles' }, tile('📷', 'Take a photo', 'Open camera', photoCamera), tile('🎥', 'Record video', 'Open camera', videoCamera)),
    maker,
    el('p', { class: 'muted small' }, `On a computer you can also drag files here. Videos: up to ${state.maxVideoSeconds} seconds and ${state.maxUploadMb} MB.`));

  const stage = el('div', { class: 'stage-preview' });
  const strip = el('div', { class: 'thumbs' });
  const looks = el('div', { class: 'looks' });
  const where = el('div', { class: 'where' });
  const caption = el('textarea', { rows: 3, placeholder: 'Say something about it…' });
  const counter = el('small', { class: 'muted' });
  const count = () => { counter.textContent = `${caption.value.length}/${caption.maxLength}`; };
  caption.addEventListener('input', count);
  const tags = el('div', { class: 'chips' });
  // Hashtag ideas follow what is being typed.
  let typing = null;
  const suggest = () => api('GET', `/api/tag-suggestions?text=${encodeURIComponent(caption.value)}`).then(({ tags: list }) => tags.replaceChildren(...list.map((t) => el('button', { type: 'button', class: 'chip', onclick: () => {
    caption.value = `${caption.value.trimEnd()} #${t} `.trimStart().slice(0, caption.maxLength);
    count(); suggest(); caption.focus();
  } }, `+ #${t}`)))).catch(() => {});
  caption.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(suggest, 500); });
  suggest();

  const choices = [1, 2, 3, 4].map((n) => el('input', { maxlength: 40, placeholder: n > 2 ? `Choice ${n} (you can skip this)` : `Choice ${n}`, 'aria-label': `Poll choice ${n}` }));
  const price = el('input', { inputmode: 'decimal', placeholder: 'Example: 2.50' });
  const opens = el('input', { type: 'datetime-local' });
  const ai = el('input', { type: 'checkbox' });
  // An option that is switched off is never sent, even if something was typed in it.
  const option = (emoji, title, hint, ...body) => {
    const toggle = el('input', { type: 'checkbox', class: 'switch', 'aria-label': title });
    const inside = el('div', { class: 'option-body', hidden: true }, body);
    toggle.addEventListener('change', () => { inside.hidden = !toggle.checked; });
    const node = el('div', { class: 'option' }, el('label', { class: 'option-head' },
      el('span', { class: 'emoji', 'aria-hidden': 'true' }, emoji), el('span', { class: 'grow' }, el('strong', {}, title), el('small', { class: 'muted' }, hint)), toggle), inside);
    return { node, toggle };
  };
  const poll = option('📊', 'Add a poll', 'Ask people to choose', choices.map((c) => el('div', { class: 'field' }, c)));
  const paid = option('💰', 'Sell this post', 'People pay from their wallet to see it', field('Price in dollars', price));
  const later = option('⏳', 'Open it later', 'Stays sealed until the date you pick', field('Opens on', opens));
  const extras = el('div', { class: 'options' }, el('h3', {}, 'Extras'), poll.node, paid.node, later.node);
  const aiRow = el('label', { class: 'option option-head' }, el('span', { class: 'emoji', 'aria-hidden': 'true' }, '🤖'),
    el('span', { class: 'grow' }, el('strong', {}, 'Made with AI'), el('small', { class: 'muted' }, 'Adds a small AI label')), ai);
  ai.classList.add('switch');
  ai.setAttribute('aria-label', 'Made with AI');

  const bar = el('progress', { max: 1, value: 0 });
  const status = el('strong', {});
  const percent = el('span', {});
  const sending = el('div', { class: 'sending', hidden: true, role: 'status' }, el('div', { class: 'row' }, status, el('span', { class: 'grow' }), percent), bar);
  const progress = (p) => { bar.value = p; percent.textContent = `${Math.round(p * 100)}%`; };
  const share = el('button', { class: 'share-button' }, 'Share');

  const move = (i) => { [files[i - 1], files[i]] = [files[i], files[i - 1]]; draw(); };
  const drop = (i) => { files.splice(i, 1); say(''); draw(); };

  function draw() {
    pickStep.hidden = files.length > 0;
    editor.hidden = !files.length;
    if (!files.length) return;
    const video = isVideo(files[0]);
    stage.replaceChildren(video ? el('video', { src: urlOf(files[0]), muted: true, loop: true, autoplay: true, playsinline: true, controls: true })
      : el('img', { src: urlOf(files[0]), alt: 'Your photo' }));
    if (!video) stage.firstChild.style.filter = FILTERS[look];
    strip.replaceChildren(...(video ? [] : files.map((f, i) => el('div', { class: 'thumb' }, el('img', { src: urlOf(f), alt: `Photo ${i + 1}` }),
      el('button', { type: 'button', class: 'x', 'aria-label': `Remove photo ${i + 1}`, onclick: () => drop(i) }, '×'),
      i ? el('button', { type: 'button', class: 'left', 'aria-label': `Move photo ${i + 1} earlier`, onclick: () => move(i) }, '‹') : null))),
      !video && !story && files.length < 10 ? el('button', { type: 'button', class: 'thumb add', onclick: () => more.click() }, '+', el('small', {}, 'Add more')) : null);
    looks.hidden = video || !canFilter || files[0].type === 'image/gif';
    looks.replaceChildren(...Object.entries(FILTERS).map(([name, css]) => {
      const sample = el('img', { src: urlOf(files[0]), alt: '' });
      sample.style.filter = css;
      return el('button', { type: 'button', class: `look ${name === look ? 'on' : ''}`, onclick: () => { look = name; draw(); } }, sample, el('small', {}, name));
    }));
    where.replaceChildren(...[[false, video ? '▶️ Video' : '🖼️ Post', 'Stays on your profile'], [true, '⚡ Story', 'Gone in 24 hours']].map(([value, label, hint]) =>
      el('button', { type: 'button', class: story === value ? 'on' : '', 'aria-pressed': String(story === value), onclick: async () => {
        if (value === story) return;
        if (value && files.length > 1) return say('A story takes one photo or video. Remove the others first.');
        if (value && isVideo(files[0]) && (await secondsOf(files[0])) > 60.5) return say('A story video can be 60 seconds at most.');
        story = value; say(''); draw();
      } }, el('strong', {}, label), el('small', {}, hint))));
    caption.maxLength = story ? 200 : 500;
    caption.value = caption.value.slice(0, caption.maxLength);
    count();
    extras.hidden = story;
    share.textContent = story ? 'Share to your story' : 'Share';
  }

  const headers = { 'X-Velt': '1' };
  async function publish() {
    const kind = kindNow();
    const first = files[0];
    const image = !isVideo(first);
    const options = story ? {} : {
      poll: poll.toggle.checked ? choices.map((c) => c.value.trim()).filter(Boolean) : undefined,
      price: paid.toggle.checked ? price.value.trim() : undefined,
      opensAt: later.toggle.checked ? new Date(opens.value).getTime() : undefined,
    };
    if (options.poll && options.poll.length < 2) throw new Error('Write at least two poll choices, or switch the poll off.');
    if (options.price !== undefined && !(Number(options.price) > 0)) throw new Error('Type a price, or switch "Sell this post" off.');
    if (options.opensAt !== undefined && !(options.opensAt > Date.now())) throw new Error('Pick a future date, or switch "Open it later" off.');
    sending.hidden = false; status.textContent = 'Getting ready…'; progress(0);
    const prepared = image ? await Promise.all(files.map((f) => preparePhoto(f, FILTERS[look]))) : files;
    const total = prepared.reduce((n, f) => n + f.size, 0);
    if (total > state.maxUploadMb * 1024 * 1024) throw new Error(`These files are too big. The limit is ${state.maxUploadMb} MB.`);
    const filename = image && first.type !== 'image/gif' ? 'photo.jpg' : first.name;
    const { id } = await api('POST', '/api/uploads', { kind, caption: caption.value, isAi: ai.checked, size: total, filename, ...options });
    status.textContent = 'Uploading…';
    if (kind === 'photo') {
      for (const [i, blob] of prepared.entries()) await send(`/api/uploads/${id}/photo`, 'PUT', blob, headers, (p) => progress((i + p) / prepared.length));
      await api('POST', `/api/uploads/${id}/publish`, {});
    } else {
      const done = await send(`/api/uploads/${id}/file`, 'PUT', prepared[0], headers, progress);
      const cf = done.cloudflare;
      if (cf) {
        status.textContent = 'Saved. Copying to Cloudflare…'; progress(0);
        try {
          if (cf.kind === 'stream') {
            const form = new FormData(); form.append('file', first);
            await send(cf.url, 'POST', form, {}, progress);
          } else await send(cf.url, 'PUT', first, { 'Content-Type': cf.contentType }, progress);
          await api('POST', `/api/videos/${id}/cloudflare-complete`, {});
        } catch (err) { toast(`Cloudflare copy failed, playing the local copy. ${err.message}`); }
      }
    }
    toast(story ? 'Added to your story' : 'Posted');
    app.go(story ? '#/' : `#/v/${id}`);
  }

  const editor = el('form', { class: 'editor', hidden: true, onsubmit: async (e) => {
    e.preventDefault();
    if (busy || !files.length) return;
    busy = true; share.disabled = true; say('');
    try { await publish(); } catch (err) { sending.hidden = true; say(err.message); }
    busy = false; share.disabled = false;
  } },
    stage, strip, looks,
    el('h3', {}, 'Where should it go?'), where,
    el('label', { class: 'field' }, el('span', { class: 'row' }, 'Caption', el('span', { class: 'grow' }), counter), caption), tags,
    extras, aiRow, sending,
    el('div', { class: 'share-bar' }, el('button', { type: 'button', class: 'ghost', onclick: () => { if (!busy) { files = []; say(''); draw(); } } }, 'Start over'), share));

  const root = el('div', { class: 'create' }, problem, pickStep, editor, gallery, photoCamera, videoCamera, more);
  root.addEventListener('dragover', (e) => { e.preventDefault(); root.classList.add('over'); });
  root.addEventListener('dragleave', () => root.classList.remove('over'));
  root.addEventListener('drop', (e) => { e.preventDefault(); root.classList.remove('over'); if (!busy) add(e.dataTransfer.files); });
  app.page(story ? 'New story' : 'New post', root);
}
