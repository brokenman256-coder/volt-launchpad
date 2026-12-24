import { el, api, toast, act, usd, when, field, table, ask, graphs, icon, rich, ago, art } from './ui.js';
import * as posts from './posts.js';
import * as fx from './fx.js';

const main = document.getElementById('main');
const nav = document.getElementById('nav');
const topbar = document.getElementById('topbar');
let state = {};
let events = null;
let cleanup = [];
let liveHandler = null;
let soundOn = false;

const REASONS = ['spam', 'fake likes or followers', 'harassment', 'hate', 'nudity', 'violence', 'scam', 'impersonation', 'other'];
const go = (hash) => (location.hash === hash ? render() : (location.hash = hash));
const needLogin = () => { if (state.me) return false; toast('Log in first'); go('#/login'); return true; };

async function refresh() {
  state = await api('GET', '/api/bootstrap');
  document.title = state.siteName;
  if (state.me && !state.appealOnly && !events) connect();
  if ((!state.me || state.appealOnly) && events) { events.close(); events = null; }
  drawNav();
}

function connect() {
  events = new EventSource('/api/events');
  events.addEventListener('message', (e) => { const d = JSON.parse(e.data); liveHandler?.('message', d); refresh().catch(() => {}); });
  events.addEventListener('notification', (e) => { const d = JSON.parse(e.data); liveHandler?.('notification', d); toast(d.text); refresh().catch(() => {}); });
}

// Cloudflare's free Quick Tunnel cannot carry live events, so ask every few seconds there instead.
if (location.hostname.endsWith('.trycloudflare.com')) {
  setInterval(async () => {
    if (!state.me || state.appealOnly || document.hidden) return;
    await refresh().catch(() => {});
    const chat = /^#\/chat\/([^/]+)/.exec(location.hash)?.[1];
    if (chat && state.unreadMessages) liveHandler?.('message', { with: decodeURIComponent(chat).toLowerCase() });
  }, 6000);
}

function links() {
  // [href, icon, label, badge, where] - where: 'extra' = sidebar + phone menu, 'top' = sidebar + phone top bar
  return [
    ['#/', 'home', 'Home'], ['#/explore', 'search', 'Discover', 0, 'top'], ['#/reels', 'reels', 'Flow'], ['#/upload', 'upload', 'Create'], ['#/inbox', 'inbox', 'Messages', state.unreadMessages],
    ['#/notifications', 'bell', 'Notifications', state.unreadNotifications + state.followRequests, 'top'],
    ['#/wallet', 'wallet', 'Wallet', 0, 'extra'], ['#/studio', 'chart', 'Studio', 0, 'extra'], ['#/saved', 'bookmark', 'Saved', 0, 'extra'], ['#/interests', 'spark', 'Your interests', 0, 'extra'], ['#/security', 'shield', 'Security', 0, 'extra'],
    ['#/cases', 'cases', 'My cases', 0, 'extra'], ['#/u/' + state.me.username, 'user', 'Profile'],
    ...(state.me.role === 'admin' ? [['/admin', 'admin', 'Admin', 0, 'extra']] : []),
  ];
}
const navItem = ([href, name, label, badge, extra]) => el('a', { href, title: label, class: `${(location.hash || '#/') === href ? 'on' : ''} ${extra === 'top' ? 'extra' : extra || ''}` },
  name === 'user' && state.me ? avatar(state.me, 26) : icon(name), el('span', { class: 'label' }, label), badge ? el('b', { class: 'badge' }, badge) : null);
const wordmark = (cls = '') => [el('img', { src: '/art/logo.svg', alt: '', class: 'logo' }), el('span', { class: cls }, state.siteName)];
const brand = () => el('a', { href: '#/', class: 'brand', 'aria-label': `${state.siteName} home` }, wordmark());

function drawNav() {
  topbar.replaceChildren(brand(), el('span', { class: 'grow' }), ...(state.me && !state.appealOnly
    ? [...links().filter((l) => l[4] === 'top').map(([h, i, l, b]) => [h, i, l, b]), ['#/more', 'menu', 'More']].map(navItem) : []));
  if (!state.me) return nav.replaceChildren(brand(), ...[['#/', 'home', 'Home'], ['#/reels', 'reels', 'Flow'], ['#/explore', 'search', 'Discover'], ['#/login', 'user', 'Log in'], ['#/register', 'upload', 'Sign up']].map(navItem));
  if (state.appealOnly) return nav.replaceChildren(brand(), navItem(['#/cases', 'cases', 'My cases']));
  // Phones: six icons at the thumb, the rest behind the menu in the top bar.
  nav.replaceChildren(brand(), ...links().map(navItem));
}

const empty = (picture, title, text, ...extra) => el('div', { class: 'empty' }, el('img', { src: `/art/${picture}.svg`, alt: '', width: 260 }), el('h2', {}, title), text ? el('p', { class: 'muted' }, text) : null, extra);
const page = (title, ...children) => main.replaceChildren(el('div', { class: 'page' }, title ? el('h1', {}, title) : null, children));
const avatar = (u, size = 40) => (u.avatar
  ? el('img', { src: u.avatar, class: 'avatar', width: size, height: size, alt: '' })
  : art(u.username, size));
const userLink = (u, plain) => el('a', { href: `#/u/${u.username}`, class: plain ? 'name' : '' }, plain ? u.username : `@${u.username}`, u.isBot ? el('span', { class: 'tag' }, 'BOT') : null);

async function report(targetType, targetId) {
  if (needLogin()) return;
  const v = await ask('Report', [{ name: 'reason', label: 'Reason', options: REASONS }, { name: 'note', label: 'Note (optional)', type: 'textarea' }], 'Send report');
  if (!v) return;
  const r = await api('POST', '/api/reports', { targetType, targetId, ...v });
  toast(`Report filed. Case ${r.caseNo}. Track it under My cases.`);
}

/* ---------- video slide ---------- */

function slide(video) {
  const player = el('video', { src: video.src || '', loop: !state.autoNext, playsinline: true, preload: 'metadata', muted: !soundOn });
  player.addEventListener('error', () => { if (!player.dataset.fallback && video.src !== video.fallbackSrc) { player.dataset.fallback = 1; player.src = video.fallbackSrc; player.play().catch(() => {}); } });
  const views = el('span', {}, `${video.views} views`);
  // Auto-next: move on when a video finishes; the last one simply replays.
  player.addEventListener('ended', () => {
    const next = player.closest('.slide')?.nextElementSibling;
    if (next && !document.querySelector('dialog')) next.scrollIntoView({ behavior: 'smooth' });
    else player.play().catch(() => {});
  });
  posts.watchViews(player, video, (n) => { views.textContent = `${n} views`; });
  const likeN = el('small', {}, video.likes), dislikeN = el('small', {}, video.dislikes), commentN = el('small', {}, video.comments);
  const likeB = el('button', { class: 'rail like', 'aria-label': 'Like' }, icon('spark'), likeN);
  const dislikeB = el('button', { class: 'rail dislike', 'aria-label': 'Dislike' }, icon('dislike'), dislikeN);
  const paint = () => {
    likeN.textContent = `${posts.topMood(video)} ${video.likes}`; dislikeN.textContent = video.dislikes;
    likeB.classList.toggle('active', video.myReaction === 'like');
    dislikeB.classList.toggle('active', video.myReaction === 'dislike');
  };
  const react = (kind) => act(async () => {
    if (needLogin()) return;
    const r = await api('PUT', `/api/videos/${video.id}/reaction`, { kind: video.myReaction === kind ? null : kind });
    Object.assign(video, r);
    paint();
    posts.moodPicker(video, node.querySelector('.frame'), paint);
  });
  likeB.addEventListener('click', react('like'));
  posts.tapZone(player, () => {
    if (player.muted) { soundOn = true; player.muted = false; if (player.paused) player.play(); } else if (player.paused) player.play(); else player.pause();
  }, () => { if (video.myReaction !== 'like') react('like')(); });
  const caption = el('p', {}, rich(video.caption));
  dislikeB.addEventListener('click', react('dislike'));
  paint();
  const follow = video.mine || video.following ? null : el('button', { class: 'follow', onclick: act(async () => {
    if (needLogin()) return;
    await api('POST', `/api/users/${video.creator.username}/follow`, {});
    follow.remove();
    toast(`Following @${video.creator.username}`);
  }) }, 'Follow');
  let node;
  const actions = el('div', { class: 'actions' });
  node = el('article', { class: 'slide' },
    el('div', { class: 'frame' },
      video.lock ? posts.lockPanel(video, (open) => node.replaceWith(slide(open))) : player,
      el('div', { class: 'meta' },
        el('div', { class: 'row' }, el('span', { class: 'ring' }, avatar(video.creator, 32)), userLink(video.creator), follow),
        video.why ? el('div', { class: 'why' }, icon('spark'), video.why) : null,
        caption,
        video.poll ? posts.pollBox(video) : null,
        el('div', { class: 'small' }, video.ai ? el('span', { class: 'tag' }, 'AI video') : null, video.featured ? el('span', { class: 'tag' }, 'Featured') : null,
          video.status === 'hidden' ? el('span', { class: 'tag' }, 'Hidden by admin') : null, views))),
    actions);
  // Nothing but the report button is useful until a locked post is opened.
  actions.append(likeB,
    el('button', { class: 'rail', 'aria-label': 'Comments', onclick: act(() => comments(video, commentN)) }, icon('comment'), commentN),
    el('button', { class: 'rail', 'aria-label': 'Share', onclick: act(() => posts.share(video)) }, icon('share'), el('small', {}, 'Share')),
    posts.saveButton(video),
    dislikeB,
    video.mine
      ? el('button', { class: 'rail', 'aria-label': 'Delete video', onclick: act(async () => {
        if (!(await ask('Delete this video?', [], 'Delete'))) return;
        await api('DELETE', `/api/videos/${video.id}`);
        node.remove(); toast('Video deleted');
      }) }, icon('trash'), el('small', {}, 'Delete'))
      : el('button', { class: 'rail', 'aria-label': 'Report video', onclick: act(() => report('video', video.id)) }, icon('flag'), el('small', {}, 'Report')));
  if (video.lock) actions.replaceChildren(actions.lastElementChild);
  else {
    posts.moments(player, video, node.querySelector('.frame'));
    node.querySelector('.frame').append(posts.controls(player));
    if (!video.mine && state.me) actions.append(el('button', { class: 'rail', 'aria-label': 'Not interested', onclick: act(async () => {
      await posts.notInterested(video);
      node.nextElementSibling?.scrollIntoView({ behavior: 'smooth' });
      node.remove();
    }) }, icon('close'), el('small', {}, 'Less')));
  }
  return node;
}

async function comments(video, counter, changed) {
  const list = el('div', { class: 'list' });
  const input = el('input', { placeholder: 'Add a comment', maxlength: 500, required: true });
  const replying = el('div', { class: 'small muted row', hidden: true });
  let parent = null;
  const replyTo = (c) => {
    parent = c?.id ?? null;
    replying.hidden = !c;
    if (c) {
      replying.replaceChildren(`Replying to @${c.user.username}`, el('button', { class: 'link', type: 'button', onclick: () => replyTo(null) }, 'Cancel'));
      input.value = `@${c.user.username} `;
      input.focus();
    }
  };
  const at = video.now ? video.now() : null;
  const pin = el('input', { type: 'checkbox' });
  const sheet = el('dialog', { class: 'sheet' });
  const close = () => { sheet.close(); sheet.remove(); };
  const count = (n) => { counter.textContent = n; video.comments = n; changed?.(); };
  const row = (c) => {
    const likes = el('button', { class: 'link' }, c.likes ? `${c.likes} ${c.likes === 1 ? 'like' : 'likes'}` : '');
    const heart = el('button', { class: `act mini like ${c.liked ? 'active' : ''}`, 'aria-label': 'Like comment', onclick: act(async () => {
      if (!state.me) { close(); return needLogin(); }
      Object.assign(c, await api('PUT', `/api/comments/${c.id}/like`, { liked: !c.liked }));
      heart.classList.toggle('active', c.liked);
      likes.textContent = c.likes ? `${c.likes} ${c.likes === 1 ? 'like' : 'likes'}` : '';
    }) }, icon('spark'));
    const own = c.user.id === state.me?.id;
    return el('div', { class: `comment ${c.parentId ? 'reply-row' : ''}` }, avatar(c.user, c.parentId ? 24 : 32),
      el('div', { class: 'grow' }, el('div', {}, el('strong', {}, c.user.username), ' ', c.atMs === null ? null : el('span', { class: 'tag' }, `@ ${posts.stamp(c.atMs)}`), rich(c.body)),
        el('div', { class: 'row small muted' }, ago(c.createdAt), likes,
          el('button', { class: 'link', onclick: () => { if (!state.me) { close(); return needLogin(); } replyTo(c); } }, 'Reply'),
          c.canDelete
            ? el('button', { class: 'link', onclick: act(async () => { await api(own ? 'DELETE' : 'POST', own ? `/api/comments/${c.id}` : `/api/admin/comments/${c.id}/delete`, own ? undefined : {}); await load(); }) }, own ? 'Delete' : 'Admin delete')
            : el('button', { class: 'link', onclick: act(async () => { close(); await report('comment', c.id); }) }, 'Report'))),
      heart);
  };
  const load = async () => {
    const { comments: rows } = await api('GET', `/api/videos/${video.id}/comments`);
    const roots = rows.filter((c) => !c.parentId);
    list.replaceChildren(...(roots.length
      ? roots.flatMap((c) => [row(c), ...rows.filter((r) => r.parentId === c.id).map(row)])
      : [el('p', { class: 'muted' }, 'No comments yet.')]));
    count(rows.length);
  };
  sheet.append(el('div', { class: 'row' }, el('h3', { class: 'grow' }, 'Comments'), el('button', { class: 'ghost', onclick: close }, 'Close')), list, replying,
    at === null ? null : el('label', { class: 'check small' }, pin, `Pin to this moment (${posts.stamp(at)}) so it pops up there`),
    el('form', { class: 'row', onsubmit: act(async () => {
      if (!state.me) { close(); return needLogin(); }
      await api('POST', `/api/videos/${video.id}/comments`, { body: input.value, parentId: parent, atMs: pin.checked ? at : undefined });
      input.value = ''; replyTo(null); pin.checked = false; await load(); await video.reloadMoments?.();
    }) }, input, el('button', {}, 'Post')));
  sheet.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(sheet);
  cleanup.push(close);
  sheet.showModal();
  await load();
}

function player(videos, more, ads = { ads: [] }) {
  let count = 0, shown = 0;
  const feed = el('div', { class: 'feed' });
  const watcher = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const v = e.target.querySelector('video');
      if (e.isIntersecting) {
        v?.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
        if (more && e.target === feed.lastElementChild) more().then(add);
      } else v?.pause();
    }
  }, { root: feed, threshold: 0.6 });
  const put = (s) => { feed.append(s); watcher.observe(s); };
  const add = (list) => list.forEach((v) => {
    put(slide(v));
    if (ads.ads.length && ++count % ads.every === 0) put(posts.adSlide(ads.ads[shown++ % ads.ads.length]));
  });
  const key = (e) => {
    if (document.querySelector('dialog') || !['ArrowDown', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    feed.scrollBy({ top: e.key === 'ArrowDown' ? feed.clientHeight : -feed.clientHeight, behavior: 'smooth' });
  };
  addEventListener('keydown', key);
  document.body.classList.add('reels');
  cleanup.push(() => { document.body.classList.remove('reels'); watcher.disconnect(); removeEventListener('keydown', key); feed.querySelectorAll('video').forEach((v) => { v.pause(); v.removeAttribute('src'); v.load(); }); });
  main.replaceChildren(feed);
  add(videos);
  if (ads.ads.length && !shown && videos.length < ads.every) put(posts.adSlide(ads.ads[shown++]));
  return feed;
}

/* ---------- pages ---------- */

const pages = {};

let homeTab = 'foryou';
pages[''] = async () => {
  const seen = [];
  let loading = false, done = false;
  const following = homeTab === 'following';
  const list = el('div', { class: 'posts' });
  const playing = new IntersectionObserver((entries) => {
    for (const e of entries) { if (e.isIntersecting) e.target.play().catch(() => {}); else e.target.pause(); }
  }, { threshold: 0.6 });
  const end = el('div', { class: 'muted center pad' });
  const ads = await api('GET', '/api/ads?placement=home').catch(() => ({ ads: [] }));
  let shown = 0;
  const load = async () => {
    if (loading || done) return;
    loading = true;
    const { posts: rows } = await api('GET', `/api/home?tab=${following ? 'following' : 'foryou'}&seen=${seen.slice(-500).join(',')}`);
    const fresh = rows.filter((v) => !seen.includes(v.id));
    done = fresh.length < 6;
    fresh.forEach((v) => {
      seen.push(v.id); list.append(posts.postCard(v, playing));
      if (ads.ads.length && seen.length % ads.every === 0) list.append(posts.adCard(ads.ads[shown++ % ads.ads.length]));
    });
    // A short feed still shows one ad, so a small site can run them from the start.
    if (done && !shown && seen.length && ads.ads.length) list.append(posts.adCard(ads.ads[shown++]));
    end.textContent = done && seen.length ? 'You are all caught up.' : '';
    loading = false;
  };
  const tabs = state.me ? el('div', { class: 'segmented' }, [['foryou', 'For you'], ['following', 'Following']].map(([key, label]) =>
    el('button', { class: key === homeTab ? 'on' : '', onclick: () => { homeTab = key; render(); } }, label))) : null;
  const tray = await posts.storyTray();
  const notice = el('div', {});
  api('GET', '/api/announcement').then(({ announcement: a }) => {
    if (!a || localStorage.getItem('velt_seen_notice') === String(a.id)) return;
    notice.replaceChildren(el('div', { class: 'notice row' }, el('span', { 'aria-hidden': 'true' }, '📣'), el('span', { class: 'grow' }, a.text),
      el('button', { class: 'link', onclick: () => { localStorage.setItem('velt_seen_notice', String(a.id)); notice.replaceChildren(); } }, 'Got it')));
  }).catch(() => {});
  await load();
  const aside = el('aside', { class: 'suggest' });
  const trends = el('div', {});
  api('GET', '/api/trends').then(({ tags }) => {
    if (tags.length) trends.replaceChildren(el('h3', { class: 'muted' }, 'Trending this week'),
      el('div', { class: 'chips' }, tags.map((t) => el('a', { class: 'chip', href: `#/tag/${encodeURIComponent(t.tag)}` }, `#${t.tag}`, el('small', {}, t.posts)))));
  }).catch(() => {});
  const people = el('div', {});
  aside.append(people, trends);
  if (state.me) api('GET', '/api/suggestions').then(({ users }) => {
    if (!users.length) return;
    people.replaceChildren(el('h3', { class: 'muted' }, 'Suggested for you'), ...users.map((u) => {
      const button = el('button', { class: 'link accent', onclick: act(async () => {
        const r = await api('POST', `/api/users/${u.username}/follow`, {});
        button.textContent = r.requested ? 'Requested' : 'Following';
        button.disabled = true;
      }) }, 'Follow');
      return el('div', { class: 'row' }, avatar(u, 36), el('div', { class: 'grow' }, userLink(u, true), el('div', { class: 'muted small' }, `${u.followers} ${u.followers === 1 ? 'follower' : 'followers'}`)), button);
    }));
  }).catch(() => {});
  main.replaceChildren(el('div', { class: 'home' }, el('div', { class: 'column' }, notice, tray, tabs, list,
    seen.length ? null : empty('empty-feed', 'Nothing to see yet', following ? 'Follow people to fill this tab.' : 'Be the first to post.', el('a', { class: 'button', href: following ? '#/explore' : '#/upload' }, following ? 'Discover people' : 'Create a post')),
    end), aside));
  const more = new IntersectionObserver((e) => e[0].isIntersecting && load(), { rootMargin: '600px' });
  more.observe(end);
  cleanup.push(() => { playing.disconnect(); more.disconnect(); });
};

pages.reels = async () => {
  const seen = new Set();
  let loading = false;
  const load = async () => {
    if (loading) return [];
    loading = true;
    const next = async () => (await api('GET', `/api/feed?seen=${[...seen].slice(-500).join(',')}`)).videos.filter((v) => !seen.has(v.id));
    let fresh = await next();
    // Flow keeps going: once everything has been shown, go round again, best matches first (not for a handful of videos).
    if (!fresh.length && seen.size >= 5) { seen.clear(); fresh = await next(); }
    fresh.forEach((v) => seen.add(v.id));
    loading = false;
    return fresh;
  };
  const first = await load();
  if (!first.length) return page(null, empty('empty-feed', 'No videos yet', 'Be the first to post.', el('a', { class: 'button', href: '#/upload/video' }, 'Upload a video')));
  player(first, load, await api('GET', '/api/ads?placement=flow').catch(() => ({ ads: [] })));
};

pages.v = async (id) => {
  const { video } = await api('GET', `/api/videos/${id}`);
  if (video.kind === 'video') return player([video]);
  if (video.kind === 'story') return posts.openStories(video.creator.username);
  const playing = new IntersectionObserver(() => {});
  page(null, el('div', { class: 'column' }, posts.postCard(video, playing)));
};

function authForm(title, fields, submit, send, footer) {
  const inputs = Object.fromEntries(fields.map(([name, , type, auto]) => [name, el('input', { type, autocomplete: auto, required: name !== 'displayName' })]));
  page(null, el('div', { class: 'auth' }, el('img', { src: '/art/hero.svg', alt: '', class: 'hero' }), el('div', { class: 'brand big-brand' }, wordmark()), el('h1', {}, title), el('form', { class: 'card', onsubmit: act(async () => {
    await send(Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value])));
  }) }, fields.map(([name, label]) => field(label, inputs[name])), el('button', {}, submit)), footer));
}
const ACCOUNT = [['username', 'Username', 'text', 'username'], ['displayName', 'Display name', 'text', 'name'], ['password', 'Password (8+ characters)', 'password', 'new-password']];

const signedIn = async () => { await refresh(); go(state.appealOnly ? '#/cases' : '#/'); };

/** Waits for the Yes or No from the person's Gmail. */
function waitForGmail(key, after) {
  const note = el('p', {}, 'Open your Gmail and tap Yes. This screen continues by itself.');
  const card = el('div', { class: 'auth' }, el('h1', {}, 'Check your Gmail'), el('div', { class: 'card' }, note,
    el('p', { class: 'muted small' }, 'No mail? Look in Spam. The link works for 10 minutes.'), el('button', { class: 'ghost', onclick: () => { card.remove(); render(); } }, 'Cancel')));
  page(null, card);
  const check = async () => {
    if (!card.isConnected) return;
    try {
      const { status } = await api('POST', '/api/approval/wait', { key });
      if (status === 'waiting') return setTimeout(check, 2000);
      if (status === 'yes') return after();
      note.textContent = 'The answer was No. Nothing was changed.';
    } catch (err) { note.textContent = err.message; }
  };
  setTimeout(check, 2000);
}

pages.confirm = async (token, chosen) => {
  const box = el('div', { class: 'auth' }, el('h1', {}, 'Is this you?'));
  page(null, box);
  const info = await api('POST', '/api/approval/info', { token });
  if (info.answered) return box.append(el('p', {}, 'This was already answered. You can close this page.'));
  const answer = (value) => act(async () => {
    const r = await api('POST', '/api/approval/answer', { token, answer: value });
    box.replaceChildren(el('h1', {}, r.yes ? 'Done' : 'Refused'), el('p', {}, r.yes ? 'Go back to the screen where you started.' : 'Nobody was let in. If you did not try this, change your password.'));
  });
  box.append(el('div', { class: 'card' }, el('p', {}, `Someone is trying to ${info.what} (@${info.username}).`), el('p', { class: 'muted small' }, `${info.device} · ${info.ip}`),
    el('div', { class: 'row' }, el('button', { class: chosen === 'no' ? 'ghost' : '', onclick: answer('yes') }, 'Yes, it is me'), el('button', { class: chosen === 'no' ? '' : 'ghost', onclick: answer('no') }, 'No'))));
};
pages.login = () => authForm('Log in', [['username', state.mailOn ? 'Gmail or username' : 'Username', 'text', 'username'], ['password', 'Password', 'password', 'current-password']], 'Log in',
  async (v) => {
    let r = await api('POST', '/api/login', v);
    if (r.needsCode) {
      const c = await ask('Two-step login', [{ name: 'code', label: '6-digit code from your app (or a backup code)', required: true }], 'Log in');
      if (!c) return;
      r = await api('POST', '/api/login', { ...v, code: c.code });
    }
    if (r.waiting) return waitForGmail(r.waiting, signedIn);
    await signedIn();
  }, el('p', {}, el('a', { href: '#/register' }, 'Create an account')));
pages.register = () => authForm('Create your account', state.mailOn ? [['email', 'Gmail address', 'email', 'email'], ...ACCOUNT] : ACCOUNT, 'Sign up', async (v) => {
  const r = await api('POST', '/api/register', v);
  if (r.waiting) return waitForGmail(r.waiting, signedIn);
  await signedIn();
},
  el('div', {}, el('p', {}, el('a', { href: '#/login' }, 'I already have an account')),
    el('p', { class: 'muted small' }, 'Velt learns from what you watch, search and tap here, and how long you stay, to choose what you see. You can see or switch this off under Your interests. The site admin can open messages for safety or legal reasons.')));
pages.setup = () => authForm('Set up your admin account', ACCOUNT, 'Create admin', async (v) => { await api('POST', '/api/setup', v); await signedIn(); },
  el('p', { class: 'muted' }, 'This account controls the whole site. Choose a long password; nothing is preset.'));

pages.explore = async () => {
  const results = el('div', {});
  const input = el('input', { type: 'search', placeholder: 'Search', maxlength: 60, 'aria-label': 'Search people and posts' });
  const { posts: popular } = await api('GET', '/api/explore');
  const show = () => results.replaceChildren(popular.length ? grid(popular, 'explore') : empty('empty-feed', 'Nothing to discover yet'));
  const chips = el('div', { class: 'chips' });
  api('GET', '/api/trends').then(({ tags }) => chips.replaceChildren(...tags.map((t) => el('a', { class: 'chip', href: `#/tag/${encodeURIComponent(t.tag)}` }, `#${t.tag}`)))).catch(() => {});
  page(null, el('form', { class: 'row search', onsubmit: act(async () => {
    const q = input.value.trim();
    if (!q) return show();
    if (/^#[\p{L}\p{N}_]+$/u.test(q)) return go(`#/tag/${encodeURIComponent(q.slice(1))}`);
    const r = await api('GET', `/api/search?q=${encodeURIComponent(q)}`);
    results.replaceChildren(
      el('h2', {}, 'People'), r.users.length ? el('div', { class: 'list' }, r.users.map(person)) : el('p', { class: 'muted' }, 'No people found.'),
      el('h2', {}, 'Posts'), r.videos.length ? grid(r.videos) : el('p', { class: 'muted' }, 'No posts found.'));
  }) }, input, el('button', {}, 'Search')), chips, results);
  show();
};
pages.search = pages.explore;

const person = (u) => el('a', { class: 'row item', href: `#/u/${u.username}` }, avatar(u, 44), el('div', { class: 'grow' }, el('strong', {}, u.username), el('div', { class: 'muted small' }, u.displayName)));

const grid = (videos, cls = '') => el('div', { class: `grid ${cls}` }, videos.map((v) => el('a', { href: `#/v/${v.id}`, 'aria-label': `Post by ${v.creator.username}` },
  v.lock ? el('b', { class: 'tile-lock' }, v.lock === 'capsule' ? '⏳' : '🔒') : v.kind === 'photo' ? el('img', { src: v.images[0], alt: v.caption, loading: 'lazy' }) : el('video', { src: `${v.fallbackSrc}#t=0.1`, preload: 'metadata', muted: true, playsinline: true }),
  v.kind === 'video' ? el('em', {}, icon('reels')) : v.images.length > 1 ? el('em', {}, icon('stack')) : null,
  el('span', {}, `♥ ${v.likes}`, v.kind === 'video' ? ` · ▶ ${v.views}` : '', v.ai ? ' · AI' : '', v.status === 'hidden' ? ' · hidden' : ''))));

pages.upload = (kind) => { if (!needLogin()) posts.createPage(kind); };

pages.tag = async (tag) => {
  const r = await api('GET', `/api/tags/${encodeURIComponent(tag)}`);
  page(`#${r.tag}`, el('p', { class: 'muted' }, `${r.posts.length} ${r.posts.length === 1 ? 'post' : 'posts'}`), r.posts.length ? grid(r.posts) : null);
};

pages.interests = async () => {
  if (needLogin()) return;
  const r = await api('GET', '/api/interests');
  const toggle = el('input', { type: 'checkbox', checked: r.personalize, onchange: act(async () => {
    await api('PATCH', '/api/interests', { personalize: toggle.checked });
    toast(toggle.checked ? 'Your feed is personalised' : 'Your feed now shows newest first');
  }) });
  const bars = r.topics.map((t) => {
    const fill = el('i', {});
    fill.style.width = `${Math.max(6, Math.round(t.strength * 100))}%`;
    return el('div', { class: 'interest' }, el('span', {}, t.name), el('b', {}, fill));
  });
  page('Your interests',
    el('p', { class: 'muted' }, 'This is what your feed has learned from what you watch, like, comment on, save and follow here. Only you see it.'),
    el('label', { class: 'check' }, toggle, 'Show me more of what I enjoy'),
    r.topics.length || r.creators.length ? [
      bars.length ? [el('h2', {}, 'Topics'), bars] : null,
      r.creators.length ? [el('h2', {}, 'Creators'), el('div', { class: 'list' }, r.creators.map(person))] : null,
      r.formats.length ? el('p', {}, `You mostly enjoy: ${r.formats.join(', ')}`) : null,
    ] : empty('empty-feed', 'Still learning', 'Watch and like a few posts and they will show up here.'),
    el('button', { class: 'ghost', onclick: act(async () => {
      if (!(await ask('Forget what was learned? Your likes and follows stay.', [], 'Reset'))) return;
      await api('DELETE', '/api/interests');
      render();
    }) }, 'Reset my interests'));
};

pages.saved = async () => {
  if (needLogin()) return;
  const r = await api('GET', '/api/saved');
  page('Saved', el('p', { class: 'muted' }, 'Only you can see what you saved.'), r.posts.length ? grid(r.posts) : empty('empty-saved', 'Nothing saved yet', 'Tap the bookmark on a post to keep it here.'));
};

pages.follows = async (name, which = 'followers') => {
  const r = await api('GET', `/api/users/${encodeURIComponent(name)}/${which === 'following' ? 'following' : 'followers'}`);
  page(which === 'following' ? 'Following' : 'Followers', el('p', {}, el('a', { href: `#/u/${name}` }, `← @${name}`)),
    r.users.length ? el('div', { class: 'list' }, r.users.map(person)) : el('p', { class: 'muted' }, 'No one yet.'));
};

pages.requests = async () => {
  if (needLogin()) return;
  const r = await api('GET', '/api/follow-requests');
  const answer = (u, accept) => act(async () => { await api('POST', `/api/follow-requests/${u.username}`, { accept }); await render(); });
  page('Follow requests', r.users.length ? el('div', { class: 'list' }, r.users.map((u) => el('div', { class: 'row item' }, avatar(u, 44),
    el('div', { class: 'grow' }, userLink(u, true)), el('button', { onclick: answer(u, true) }, 'Confirm'), el('button', { class: 'ghost', onclick: answer(u, false) }, 'Delete'))))
    : el('p', { class: 'muted' }, 'No requests.'));
};

pages.u = async (name) => {
  const p = await api('GET', `/api/users/${encodeURIComponent(name)}`);
  const u = p.user;
  const toggle = (label, fn) => el('button', { class: label === 'Follow' ? '' : 'ghost', onclick: act(async () => { if (needLogin()) return; await fn(); await render(); }) }, label);
  const stat = (n, one, many, href) => el(href ? 'a' : 'div', href ? { href } : {}, el('strong', {}, n), ' ', n === 1 ? one : many);
  const badges = el('div', { class: 'chips badges' });
  api('GET', `/api/users/${encodeURIComponent(u.username)}/badges`).then((r) => badges.replaceChildren(...r.badges.map((b) => el('span', { class: 'chip' }, `${b.icon} ${b.name}`)))).catch(() => {});
  page(null,
    el('header', { class: 'profile' },
      p.hasStory
        ? el('button', { class: 'ring big-ring', 'aria-label': 'View story', onclick: act(async () => { if (!needLogin()) await posts.openStories(u.username); }) }, avatar(u, 86))
        : el('span', { class: 'ring big-ring none' }, avatar(u, 86)),
      el('div', { class: 'who' },
        el('h1', {}, u.username, u.isBot ? el('span', { class: 'tag' }, 'BOT') : null, u.banned ? el('span', { class: 'tag' }, 'BANNED') : null),
        el('div', { class: 'stats' }, stat(p.posts, 'post', 'posts'), stat(p.followers, 'follower', 'followers', `#/follows/${u.username}/followers`), stat(p.followingCount, 'following', 'following', `#/follows/${u.username}/following`))),
      el('div', { class: 'about' },
        el('strong', {}, u.displayName),
        el('p', {}, u.bio),
        u.website ? el('a', { href: u.website, rel: 'noopener noreferrer nofollow', target: '_blank' }, u.website) : null),
      el('div', { class: 'row wrap buttons' }, p.isMe
        ? [el('a', { class: 'button ghost', href: '#/settings' }, 'Edit profile'), el('a', { class: 'button ghost', href: '#/studio' }, 'Studio')]
        : [p.blocked ? null : toggle(p.following ? 'Unfollow' : p.requested ? 'Requested' : 'Follow', () => api(p.following || p.requested ? 'DELETE' : 'POST', `/api/users/${u.username}/follow`, {})),
          el('a', { class: 'button ghost', href: `#/chat/${u.username}` }, 'Message'),
          u.isBot ? null : toggle('Tip', async () => {
            const v = await ask(`Tip @${u.username}`, [{ name: 'amount', label: 'Amount in dollars', required: true }], 'Send tip');
            if (v) { await api('POST', '/api/wallet/tip', { to: u.username, amount: v.amount }); toast('Tip sent'); }
          }),
          toggle(p.blocked ? 'Unblock' : 'Block', () => api(p.blocked ? 'DELETE' : 'POST', `/api/users/${u.username}/block`, {})),
          el('button', { class: 'ghost', onclick: act(() => report('user', u.id)) }, 'Report')])),
    badges,
    el('div', { class: 'tabline' }, el('span', { class: 'on' }, icon('grid'), 'Posts'), p.isMe ? el('a', { href: '#/saved' }, icon('bookmark'), 'Saved') : null),
    p.locked ? el('p', { class: 'center' }, el('strong', {}, 'This account is private.'), ' Follow to see their posts and stories.')
      : p.videos.length ? grid(p.videos) : el('p', { class: 'muted center' }, 'No posts yet.'));
};

pages.settings = async () => {
  if (needLogin()) return;
  const me = state.me;
  const inputs = {
    username: el('input', { value: me.username, maxlength: 24 }), displayName: el('input', { value: me.displayName, maxlength: 50 }),
    bio: el('textarea', { rows: 3, maxlength: 300 }), website: el('input', { value: me.website, maxlength: 200 }),
  };
  inputs.bio.value = me.bio;
  const pic = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp' });
  const secret = el('input', { type: 'checkbox', checked: me.private });
  const { users: blocked } = await api('GET', '/api/blocks');
  page('Edit profile',
    el('form', { class: 'card narrow', onsubmit: act(async () => {
      await api('PATCH', '/api/profile', { ...Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value])), private: secret.checked });
      if (pic.files[0]) await api('PUT', '/api/profile/avatar', pic.files[0]);
      await refresh(); toast('Saved'); go(`#/u/${state.me.username}`);
    }) }, field('Username', inputs.username), field('Display name', inputs.displayName), field('Bio', inputs.bio), field('Website', inputs.website),
    field('Avatar (PNG, JPG, GIF, WebP, up to 2 MB)', pic), el('label', { class: 'check' }, secret, 'Private account (only followers you approve see your posts and stories)'), el('button', {}, 'Save')),
    el('h2', {}, 'Blocked accounts'),
    blocked.length ? el('div', { class: 'list' }, blocked.map((u) => el('div', { class: 'row' }, userLink(u),
      el('button', { class: 'ghost', onclick: act(async () => { await api('DELETE', `/api/users/${u.username}/block`); await render(); }) }, 'Unblock')))) : el('p', { class: 'muted' }, 'You have not blocked anyone.'),
    el('a', { class: 'button ghost', href: '#/security' }, 'Password and security'), ' ',
    el('button', { class: 'ghost', onclick: act(logout) }, 'Log out'));
};

pages.security = async () => {
  if (needLogin()) return;
  const r = await api('GET', '/api/sessions');
  const secretBox = (label, auto = 'current-password') => el('input', { type: 'password', autocomplete: auto, required: true, 'aria-label': label });
  const current = secretBox('Current password'), next = secretBox('New password', 'new-password');
  const password = [{ name: 'password', label: 'Your password', type: 'password', required: true }];
  const turnOn = act(async () => {
    const v = await ask('Turn on two-step login', password, 'Continue');
    if (!v) return;
    const s = await api('POST', '/api/2fa/start', v);
    const c = await ask('Add this key to an authenticator app', [{ name: 'key', label: 'Key (type it into Google Authenticator or similar)', value: s.secret.match(/.{1,4}/g).join(' ') },
      { name: 'code', label: '6-digit code the app shows', required: true }], 'Turn on');
    if (!c) return;
    const done = await api('POST', '/api/2fa/enable', { code: c.code });
    await ask('Save these backup codes now', [{ name: 'codes', label: 'Each works once if you lose your phone. They are not shown again.', type: 'textarea', value: done.recoveryCodes.join('\n') }], 'I saved them');
    render();
  });
  const turnOff = act(async () => {
    const v = await ask('Turn off two-step login', password, 'Turn off');
    if (v) { await api('POST', '/api/2fa/disable', v); render(); }
  });
  const addGmail = act(async () => {
    const v = await ask('Add your Gmail', [{ name: 'email', label: 'Gmail address', type: 'email', required: true }, ...password], 'Send the question');
    if (v) { const sent = await api('POST', '/api/email', v); waitForGmail(sent.waiting, async () => { await refresh(); toast('Gmail added'); await render(); }); }
  });
  page('Security',
    !state.mailOn ? null : el('div', { class: 'card narrow' }, el('h2', {}, 'Gmail sign-in'),
      state.me.email ? el('p', {}, `On for ${state.me.email}. Each login asks Yes or No there.`) : [el('p', { class: 'muted' }, 'Add your Gmail so each login has to be approved from it.'), el('button', { onclick: addGmail }, 'Add Gmail')]),
    el('form', { class: 'card narrow', onsubmit: act(async () => {
      await api('POST', '/api/password', { current: current.value, next: next.value });
      current.value = next.value = '';
      toast('Password changed. Other devices were logged out.');
    }) }, el('h2', {}, 'Change password'), field('Current password', current), field('New password (8+ characters)', next), el('button', {}, 'Change password')),
    el('div', { class: 'card narrow' }, el('h2', {}, `Two-step login: ${r.twoFactor ? 'on' : 'off'}`),
      el('p', { class: 'muted' }, 'Asks for a code from your phone as well as your password.'),
      el('button', { class: r.twoFactor ? 'ghost' : '', onclick: r.twoFactor ? turnOff : turnOn }, r.twoFactor ? 'Turn off' : 'Turn on')),
    el('div', { class: 'card narrow' }, el('h2', {}, 'Logged-in devices'),
      r.sessions.map((s) => el('p', {}, el('strong', {}, s.current ? 'This device' : 'Another device'), el('br'), el('span', { class: 'muted small' }, `${s.ip} · since ${when(s.createdAt)} · ${s.agent.slice(0, 60)}`))),
      r.sessions.length > 1 ? el('button', { class: 'ghost', onclick: act(async () => { await api('POST', '/api/sessions/logout-others', {}); render(); }) }, 'Log out other devices') : null),
    el('div', { class: 'card narrow' }, el('h2', {}, 'Delete account'),
      el('p', { class: 'muted' }, 'Removes your posts, comments, messages and profile for good. Money records are kept.'),
      el('button', { class: 'danger', onclick: act(async () => {
        const v = await ask('Delete your account for good? This cannot be undone.', password, 'Delete my account');
        if (!v) return;
        await api('POST', '/api/account/delete', v);
        await refresh(); toast('Your account was deleted'); go('#/login');
      }) }, 'Delete my account')));
};

async function logout() {
  await api('POST', '/api/logout', {});
  await refresh();
  go('#/login');
}

pages.inbox = async () => {
  if (needLogin()) return;
  const list = el('div', { class: 'list' });
  const load = async () => {
    const { chats } = await api('GET', '/api/chats');
    list.replaceChildren(...(chats.length ? chats.map((c) => el('a', { class: 'row item', href: `#/chat/${c.user.username}` }, avatar(c.user),
      el('div', { class: 'grow' }, el('strong', {}, `@${c.user.username}`), el('div', { class: 'muted small clip' }, (c.last.mine ? 'You: ' : '') + (c.last.removed ? 'Message removed' : c.last.body || 'Shared a post'))),
      c.unread ? el('b', { class: 'badge' }, c.unread) : null))
      : [empty('empty-inbox', 'No messages yet', 'Open a profile and press Message.')]));
  };
  page('Inbox', list);
  liveHandler = (type) => type === 'message' && load();
  await load();
};

pages.chat = async (name) => {
  if (needLogin()) return;
  const box = el('div', { class: 'thread' });
  const input = el('input', { placeholder: 'Message', maxlength: 2000, required: true, autocomplete: 'off' });
  let other;
  const load = async () => {
    const r = await api('GET', `/api/chats/${encodeURIComponent(name)}`);
    other = r.user;
    box.replaceChildren(...r.messages.map((m) => el('div', { class: `bubble ${m.mine ? 'mine' : ''}` },
      m.removed ? el('em', {}, 'Message removed') : [
        !m.post ? null : m.post.unavailable ? el('em', {}, 'Post unavailable') : m.post.locked ? el('a', { class: 'shared', href: `#/v/${m.post.id}` }, `🔒 Locked post by ${m.post.username}`) : el('a', { class: 'shared', href: m.post.kind === 'story' ? `#/u/${m.post.username}` : `#/v/${m.post.id}` },
          m.post.mime.startsWith('image/') ? el('img', { src: `/media/video/${m.post.id}`, alt: '' }) : el('video', { src: `/media/video/${m.post.id}#t=0.1`, preload: 'metadata', muted: true }),
          el('small', {}, `${m.post.kind === 'story' ? 'Story' : 'Post'} by ${m.post.username}`)),
        m.body],
      el('div', { class: 'small muted' }, when(m.createdAt), !m.mine && !m.removed ? el('button', { class: 'link', onclick: act(() => report('message', m.id)) }, ' Report') : null))));
    box.scrollTop = box.scrollHeight;
  };
  await load();
  page(null, el('h1', {}, userLink(other)), el('p', { class: 'muted small' }, 'Messages are not end-to-end encrypted. The site admin can open them for safety or legal reasons.'), box, el('form', { class: 'row', onsubmit: act(async () => {
    const value = input.value; input.value = '';
    try { await api('POST', `/api/chats/${other.username}`, { body: value }); } catch (err) { input.value = value; throw err; }
    await load();
  }) }, input, el('button', {}, 'Send')));
  box.scrollTop = box.scrollHeight;
  liveHandler = (type, data) => type === 'message' && data.with === other.username && load().then(refresh);
  await refresh();
};

pages.notifications = async () => {
  if (needLogin()) return;
  const { notifications } = await api('GET', '/api/notifications');
  page('Notifications', state.followRequests ? el('a', { class: 'row item unread', href: '#/requests' }, `Follow requests (${state.followRequests})`) : null, notifications.length ? el('div', { class: 'list' }, notifications.map((n) => el('a', { class: `row item ${n.readAt ? '' : 'unread'}`, href: n.link || '#/notifications' },
    el('div', { class: 'grow' }, n.text, el('div', { class: 'muted small' }, when(n.createdAt)))))) : el('p', { class: 'muted' }, 'Nothing yet.'));
  await api('POST', '/api/notifications/read', {});
  await refresh();
};

pages.wallet = async () => {
  if (needLogin()) return;
  const w = await api('GET', '/api/wallet');
  const to = el('input', { required: true, placeholder: 'username' }), tipAmount = el('input', { required: true, inputmode: 'decimal', placeholder: '5.00' });
  const amount = el('input', { required: true, inputmode: 'decimal', placeholder: '20.00' });
  const network = el('select', {}, el('option', {}, 'TRC-20'), el('option', {}, 'ERC-20'));
  const address = el('input', { required: true, maxlength: 64, autocomplete: 'off', spellcheck: 'false' });
  const e = w.earning;
  page('Wallet',
    el('p', { class: 'muted small' }, e.rate ? `Views on your videos are earning ${usd(e.rate)} per 1,000.`
      : !e.eligible ? `Views start earning at ${e.need.followers} followers and ${e.need.views} views. You have ${e.followers} and ${e.views}.`
        : !e.budgetLeft ? 'Today\'s budget for view earnings is used up. It starts again tomorrow (UTC).' : 'Views are not earning money right now.'),
    el('div', { class: 'cards' },
      el('section', { class: 'card' }, el('h3', {}, 'Available'), el('div', { class: 'big' }, usd(w.available))),
      el('section', { class: 'card' }, el('h3', {}, 'Locked for payout'), el('div', { class: 'big' }, usd(w.locked)))),
    el('div', { class: 'cards' },
      el('form', { class: 'card', onsubmit: act(async () => {
        await api('POST', '/api/wallet/tip', { to: to.value.replace(/^@/, ''), amount: tipAmount.value }); toast('Tip sent'); await render();
      }) }, el('h3', {}, 'Tip a creator'), field('To', to), field('Dollars', tipAmount), el('button', {}, 'Send tip')),
      el('form', { class: 'card', onsubmit: act(async () => {
        await api('POST', '/api/wallet/payout', { amount: amount.value, network: network.value, address: address.value }); toast('Payout requested'); await render();
      }) }, el('h3', {}, 'Request a USDT payout'),
        el('p', { class: 'muted small' }, `1 USDT = 1 USD. Minimum ${usd(state.minPayoutCents)}. Fee ${usd(state.payoutFeeCents)}, taken out of the amount. Double-check the address: a transfer cannot be undone.`),
        field('Amount in dollars', amount), field('Network', network), field('Your receive address', address), el('button', {}, 'Request payout'))),
    el('h2', {}, 'Payouts'),
    table(['Requested', 'Amount', 'You receive', 'Network', 'Address', 'Status', 'Detail'],
      w.payouts.map((p) => [when(p.createdAt), usd(p.amount), `${usd(p.amount - p.fee).slice(1)} USDT`, p.network, el('code', {}, p.address), p.status.replace('_', ' '), p.txHash ? el('code', {}, p.txHash) : p.reason || ''])),
    el('h2', {}, 'Ledger'),
    table(['Time', 'Entry', 'Balance', 'Amount', 'Note'], w.ledger.map((l) => [when(l.createdAt), `#${l.id} ${l.reason.replaceAll('_', ' ')}`, l.bucket, usd(l.amount), l.note])));
};

pages.studio = async (range = '7') => {
  if (needLogin()) return;
  const data = await api('GET', `/api/studio?range=${Number(range) || 7}`);
  page('Studio', el('div', { class: 'row' }, [7, 28, 90].map((r) => el('a', { class: `button ${data.range === r ? '' : 'ghost'}`, href: `#/studio/${r}` }, `Last ${r} days`))), graphs(data));
};

pages.cases = async () => {
  if (!state.me) return go('#/login');
  const c = await api('GET', '/api/cases');
  const review = (type, item) => [
    item.review ? el('div', { class: 'small' }, `Review ${item.review.status}`, item.review.response ? `: ${item.review.response}` : '') : null,
    item.canRequestReview ? el('button', { onclick: act(async () => {
      const v = await ask('Request review', [{ name: 'body', label: 'Why should this decision change?', type: 'textarea', required: true }], 'Send');
      if (!v) return;
      await api('POST', '/api/review-requests', { type, id: item.id, body: v.body }); toast('Review requested'); await render();
    }) }, 'Request review') : null];
  page('My cases',
    state.appealOnly ? el('div', { class: 'card warn' }, el('p', {}, 'Your account is banned. You can only request a review of a decision here.'), el('button', { class: 'ghost', onclick: act(logout) }, 'Log out')) : null,
    c.bans.length ? [el('h2', {}, 'Bans'), table(['When', 'By', 'Reason', 'State', 'Review'], c.bans.map((b) => [when(b.createdAt), b.source.replace('_', ' '), b.reason, b.liftedAt ? 'lifted' : 'active', review('ban', b)]))] : null,
    c.removals.length ? [el('h2', {}, 'Removed content'), table(['When', 'What', 'Reason', 'State', 'Review'], c.removals.map((r) => [when(r.createdAt), `${r.targetType} #${r.targetId}`, r.reason, r.reversedAt ? 'restored' : r.action === 'hide' ? 'hidden' : 'removed', review('removal', r)]))] : null,
    c.adjustments.length ? [el('h2', {}, 'Count changes'), table(['When', 'What', 'Change', 'Reason', 'Review'], c.adjustments.map((a) => [when(a.createdAt), `${a.targetType} #${a.targetId} ${a.metric}`, (a.delta > 0 ? '+' : '') + a.delta, a.reason + (a.corrected ? ' (corrected)' : ''), review('adjustment', a)]))] : null,
    el('h2', {}, 'My reports'),
    table(['Case', 'About', 'Reason', 'Status', 'Result', 'Review'], c.reports.map((r) => [r.caseNo, r.targetType, r.reason, r.status.replace('_', ' '), r.resolution || '', review('report', r)]), 'You have not reported anything.'));
};

const HELP = {
  Wallet: 'Your money, tips and withdrawals', Studio: 'Charts of views, likes and earnings', Saved: 'Posts you kept',
  'Your interests': 'Why you see what you see', Security: 'Password, two-step login, devices', 'My cases': 'Your reports and reviews', Admin: 'Run the site',
};
pages.more = () => {
  if (needLogin()) return;
  const row = (href, picture, label, hint, badge) => el('a', { class: 'row item menu-row', href }, el('span', { class: 'menu-icon' }, icon(picture)),
    el('span', { class: 'grow' }, el('strong', {}, label), el('small', { class: 'muted' }, hint)), badge ? el('b', { class: 'badge' }, badge) : null);
  page('Menu', el('div', { class: 'list' },
    links().filter((l) => l[4] === 'extra').map(([href, name, label, badge]) => row(href, name, label, HELP[label], badge)),
    row('#/settings', 'user', 'Edit profile', 'Name, photo, private account')),
  el('p', { class: 'muted small' }, 'Tip: open your browser menu and choose "Add to Home screen" to use this like an app.'));
};

// One screen is drawn at a time, so a slow earlier screen can never paint over a newer one.
let drawing = Promise.resolve();
// Changes that arrive before the next draw starts share it: redrawing the same screen twice would wipe a half-filled form.
let waiting = false;
function render() {
  if (!waiting) { waiting = true; drawing = drawing.then(() => { waiting = false; return draw(); }).catch(() => {}); }
  return drawing;
}

async function draw() {
  cleanup.splice(0).forEach((fn) => fn());
  liveHandler = null;
  const [name = '', ...args] = location.hash.replace(/^#\/?/, '').split('/');
  try {
    await refresh();
    if (state.needsSetup) return pages.setup();
    if (state.appealOnly) return await pages.cases();
    if (state.maintenance && state.me?.role !== 'admin' && name !== 'login')
      return page('Back soon', el('p', {}, `${state.siteName} is in maintenance mode.`), el('a', { href: '#/login' }, 'Admin log in'));
    await (Object.hasOwn(pages, name) ? pages[name] : pages[''])(...args.map(decodeURIComponent));
  } catch (err) {
    page('That did not work', el('p', {}, err.message), el('a', { href: '#/' }, 'Back to the feed'));
  }
}

// Screen time: a small ping while the app is on screen.
setInterval(() => { if (state.me && !state.appealOnly && !document.hidden) api('POST', '/api/heartbeat', {}).catch(() => {}); }, 30_000);
// Tell the server when a screen breaks, so it shows under Admin → monitor.
let reports = 0;
const reportError = (message) => { if (reports++ < 5) api('POST', '/api/client-error', { where: location.hash || '/', message }).catch(() => {}); };
addEventListener('error', (e) => reportError(e.message));
addEventListener('unhandledrejection', (e) => { if (!e.reason?.status) reportError(e.reason?.message || String(e.reason)); });
posts.setup({ state: () => state, needLogin, avatar, userLink, report, comments, go, page, onLeave: (fn) => cleanup.push(fn), afterStory: () => { if ((location.hash || '#/') === '#/') render(); } });
addEventListener('hashchange', render);
fx.start();
// Tapping the tab you are already on reloads it.
for (const bar of [nav, topbar]) bar.addEventListener('click', (e) => { if (e.target.closest('a')?.getAttribute('href') === (location.hash || '#/')) render(); });
render();
