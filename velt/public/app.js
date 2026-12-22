import { el, api, toast, act, usd, when, field, table, ask, graphs, icon } from './ui.js';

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

function links() {
  return [
    ['#/', 'home', 'Feed'], ['#/search', 'search', 'Search'], ['#/upload', 'upload', 'Upload'], ['#/inbox', 'inbox', 'Inbox', state.unreadMessages],
    ['#/notifications', 'bell', 'Alerts', state.unreadNotifications, 'extra'], ['#/wallet', 'wallet', 'Wallet'], ['#/studio', 'chart', 'Studio', 0, 'extra'],
    ['#/cases', 'cases', 'My cases', 0, 'extra'], ['#/u/' + state.me.username, 'user', 'Profile'],
    ...(state.me.role === 'admin' ? [['/admin', 'admin', 'Admin', 0, 'extra']] : []),
  ];
}
const navItem = ([href, name, label, badge, extra]) => el('a', { href, title: label, class: `${(location.hash || '#/') === href ? 'on' : ''} ${extra || ''}` },
  name === 'user' && state.me ? avatar(state.me, 26) : icon(name), el('span', { class: 'label' }, label), badge ? el('b', { class: 'badge' }, badge) : null);
const brand = () => el('a', { href: '#/', class: 'brand', 'aria-label': `${state.siteName} home` }, state.siteName);

function drawNav() {
  topbar.replaceChildren(brand(), el('span', { class: 'grow' }),
    ...(state.me && !state.appealOnly ? [['#/notifications', 'bell', 'Notifications', state.unreadNotifications], ['#/more', 'menu', 'More']].map(navItem) : []));
  if (!state.me) return nav.replaceChildren(brand(), ...[['#/', 'home', 'Feed'], ['#/search', 'search', 'Search'], ['#/login', 'user', 'Log in'], ['#/register', 'upload', 'Sign up']].map(navItem));
  if (state.appealOnly) return nav.replaceChildren(brand(), navItem(['#/cases', 'cases', 'My cases']));
  // Phones: six icons at the thumb, the rest behind the menu in the top bar.
  nav.replaceChildren(brand(), ...links().map(navItem));
}

const page = (title, ...children) => main.replaceChildren(el('div', { class: 'page' }, title ? el('h1', {}, title) : null, children));
const avatar = (u, size = 40) => (u.avatar
  ? el('img', { src: u.avatar, class: 'avatar', width: size, height: size, alt: '' })
  : el('span', { class: 'avatar', style: `width:${size}px;height:${size}px` }, u.username[0].toUpperCase()));
const userLink = (u) => el('a', { href: `#/u/${u.username}` }, `@${u.username}`, u.isBot ? el('span', { class: 'tag' }, 'BOT') : null);

async function report(targetType, targetId) {
  if (needLogin()) return;
  const v = await ask('Report', [{ name: 'reason', label: 'Reason', options: REASONS }, { name: 'note', label: 'Note (optional)', type: 'textarea' }], 'Send report');
  if (!v) return;
  const r = await api('POST', '/api/reports', { targetType, targetId, ...v });
  toast(`Report filed. Case ${r.caseNo}. Track it under My cases.`);
}

/* ---------- video slide ---------- */

function slide(video) {
  const player = el('video', { src: video.src, loop: true, playsinline: true, preload: 'metadata', muted: !soundOn });
  player.addEventListener('error', () => { if (!player.dataset.fallback && video.src !== video.fallbackSrc) { player.dataset.fallback = 1; player.src = video.fallbackSrc; player.play().catch(() => {}); } });
  player.addEventListener('click', () => {
    if (player.muted) { soundOn = true; player.muted = false; if (player.paused) player.play(); } else if (player.paused) player.play(); else player.pause();
  });
  let watched = 0, last = null, counted = false;
  player.addEventListener('timeupdate', () => {
    if (last !== null && player.currentTime > last) watched += player.currentTime - last;
    last = player.currentTime;
    if (!counted && state.me && watched >= Math.min(2, (player.duration || 2) * 0.8)) {
      counted = true;
      api('POST', `/api/videos/${video.id}/view`, {}).then((r) => { views.textContent = `${r.views} views`; }).catch(() => {});
    }
  });
  const views = el('span', {}, `${video.views} views`);
  const likeN = el('small', {}, video.likes), dislikeN = el('small', {}, video.dislikes), commentN = el('small', {}, video.comments);
  const likeB = el('button', { class: 'rail like', 'aria-label': 'Like' }, icon('heart'), likeN);
  const dislikeB = el('button', { class: 'rail dislike', 'aria-label': 'Dislike' }, icon('dislike'), dislikeN);
  const paint = () => {
    likeB.classList.toggle('active', video.myReaction === 'like');
    dislikeB.classList.toggle('active', video.myReaction === 'dislike');
  };
  const react = (kind) => act(async () => {
    if (needLogin()) return;
    const r = await api('PUT', `/api/videos/${video.id}/reaction`, { kind: video.myReaction === kind ? null : kind });
    Object.assign(video, r);
    likeN.textContent = r.likes; dislikeN.textContent = r.dislikes; paint();
  });
  likeB.addEventListener('click', react('like'));
  dislikeB.addEventListener('click', react('dislike'));
  paint();
  const follow = video.mine || video.following ? null : el('button', { class: 'follow', onclick: act(async () => {
    if (needLogin()) return;
    await api('POST', `/api/users/${video.creator.username}/follow`, {});
    follow.remove();
    toast(`Following @${video.creator.username}`);
  }) }, 'Follow');
  const node = el('article', { class: 'slide' },
    el('div', { class: 'frame' },
      player,
      el('div', { class: 'meta' },
        el('div', { class: 'row' }, el('span', { class: 'ring' }, avatar(video.creator, 32)), userLink(video.creator), follow),
        el('p', {}, video.caption),
        el('div', { class: 'small' }, video.ai ? el('span', { class: 'tag' }, 'AI video') : null, video.featured ? el('span', { class: 'tag' }, 'Featured') : null,
          video.status === 'hidden' ? el('span', { class: 'tag' }, 'Hidden by admin') : null, views))),
    el('div', { class: 'actions' }, likeB,
      el('button', { class: 'rail', 'aria-label': 'Comments', onclick: act(() => comments(video, commentN)) }, icon('comment'), commentN),
      dislikeB,
      video.mine
        ? el('button', { class: 'rail', 'aria-label': 'Delete video', onclick: act(async () => {
          if (!(await ask('Delete this video?', [], 'Delete'))) return;
          await api('DELETE', `/api/videos/${video.id}`);
          node.remove(); toast('Video deleted');
        }) }, icon('trash'), el('small', {}, 'Delete'))
        : el('button', { class: 'rail', 'aria-label': 'Report video', onclick: act(() => report('video', video.id)) }, icon('flag'), el('small', {}, 'Report'))));
  return node;
}

async function comments(video, counter) {
  const list = el('div', { class: 'list' });
  const input = el('input', { placeholder: 'Add a comment', maxlength: 500, required: true });
  const sheet = el('dialog', { class: 'sheet' });
  const close = () => { sheet.close(); sheet.remove(); };
  const load = async () => {
    const { comments: rows } = await api('GET', `/api/videos/${video.id}/comments`);
    list.replaceChildren(...(rows.length ? rows.map((c) => el('div', { class: 'comment' }, avatar(c.user, 30),
      el('div', { class: 'grow' }, el('div', { class: 'small' }, `@${c.user.username} · ${when(c.createdAt)}`), el('div', {}, c.body)),
      c.canDelete && c.user.id === state.me?.id
        ? el('button', { class: 'ghost', onclick: act(async () => { await api('DELETE', `/api/comments/${c.id}`); counter.textContent = Number(counter.textContent) - 1; await load(); }) }, 'Delete')
        : c.canDelete
          ? el('button', { class: 'ghost', onclick: act(async () => { await api('POST', `/api/admin/comments/${c.id}/delete`, {}); counter.textContent = Number(counter.textContent) - 1; await load(); }) }, 'Admin delete')
          : el('button', { class: 'ghost', 'aria-label': 'Report comment', onclick: act(async () => { close(); await report('comment', c.id); }) }, '⚑')))
      : [el('p', { class: 'muted' }, 'No comments yet.')]));
  };
  sheet.append(el('div', { class: 'row' }, el('h3', { class: 'grow' }, 'Comments'), el('button', { class: 'ghost', onclick: close }, 'Close')), list,
    el('form', { class: 'row', onsubmit: act(async () => {
      if (!state.me) { close(); return needLogin(); }
      const r = await api('POST', `/api/videos/${video.id}/comments`, { body: input.value });
      input.value = ''; counter.textContent = r.comments; await load();
    }) }, input, el('button', {}, 'Post')));
  sheet.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(sheet);
  cleanup.push(close);
  sheet.showModal();
  await load();
}

function player(videos, more) {
  const feed = el('div', { class: 'feed' });
  const watcher = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const v = e.target.querySelector('video');
      if (e.isIntersecting) {
        v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
        if (more && e.target === feed.lastElementChild) more().then(add);
      } else v.pause();
    }
  }, { root: feed, threshold: 0.6 });
  const add = (list) => list.forEach((v) => { const s = slide(v); feed.append(s); watcher.observe(s); });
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
  return feed;
}

/* ---------- pages ---------- */

const pages = {};

pages[''] = async () => {
  let offset = 0, loading = false;
  const load = async () => {
    if (loading) return [];
    loading = true;
    const { videos } = await api('GET', `/api/feed?offset=${offset}`);
    offset += videos.length;
    loading = false;
    return videos;
  };
  const first = await load();
  if (!first.length) return page('Nothing to watch yet', el('p', {}, 'Be the first to post.'), el('a', { class: 'button', href: '#/upload' }, 'Upload a video'));
  player(first, load);
};

pages.v = async (id) => player([(await api('GET', `/api/videos/${id}`)).video]);

function authForm(title, fields, submit, send, footer) {
  const inputs = Object.fromEntries(fields.map(([name, , type, auto]) => [name, el('input', { type, autocomplete: auto, required: name !== 'displayName' })]));
  page(null, el('div', { class: 'auth' }, el('div', { class: 'brand big-brand' }, state.siteName), el('h1', {}, title), el('form', { class: 'card', onsubmit: act(async () => {
    await send(Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value])));
  }) }, fields.map(([name, label]) => field(label, inputs[name])), el('button', {}, submit)), footer));
}
const ACCOUNT = [['username', 'Username', 'text', 'username'], ['displayName', 'Display name', 'text', 'name'], ['password', 'Password (8+ characters)', 'password', 'new-password']];

const signedIn = async () => { await refresh(); go(state.appealOnly ? '#/cases' : '#/'); };
pages.login = () => authForm('Log in', [['username', 'Username', 'text', 'username'], ['password', 'Password', 'password', 'current-password']], 'Log in',
  async (v) => { await api('POST', '/api/login', v); await signedIn(); }, el('p', {}, el('a', { href: '#/register' }, 'Create an account')));
pages.register = () => authForm('Create your account', ACCOUNT, 'Sign up', async (v) => { await api('POST', '/api/register', v); await signedIn(); },
  el('p', {}, el('a', { href: '#/login' }, 'I already have an account')));
pages.setup = () => authForm('Set up your admin account', ACCOUNT, 'Create admin', async (v) => { await api('POST', '/api/setup', v); await signedIn(); },
  el('p', { class: 'muted' }, 'This account controls the whole site. Choose a long password; nothing is preset.'));

pages.search = async () => {
  const results = el('div', {});
  const input = el('input', { type: 'search', placeholder: 'Search people and videos', maxlength: 60 });
  page('Search', el('form', { class: 'row', onsubmit: act(async () => {
    const r = await api('GET', `/api/search?q=${encodeURIComponent(input.value)}`);
    results.replaceChildren(
      el('h2', {}, 'People'), r.users.length ? el('div', { class: 'list' }, r.users.map((u) => el('div', { class: 'row' }, avatar(u), userLink(u), el('span', { class: 'muted' }, u.displayName)))) : el('p', { class: 'muted' }, 'No people found.'),
      el('h2', {}, 'Videos'), r.videos.length ? grid(r.videos) : el('p', { class: 'muted' }, 'No videos found.'));
  }) }, input, el('button', {}, 'Search')), results);
};

const grid = (videos) => el('div', { class: 'grid' }, videos.map((v) => el('a', { href: `#/v/${v.id}` },
  el('video', { src: `${v.fallbackSrc}#t=0.1`, preload: 'metadata', muted: true, playsinline: true }),
  el('span', {}, `▶ ${v.views}`, v.ai ? ' · AI' : '', v.status === 'hidden' ? ' · hidden' : ''))));

function upload(url, method, body, headers, onProgress) {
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

pages.upload = () => {
  if (needLogin()) return;
  const file = el('input', { type: 'file', accept: 'video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov', required: true });
  const caption = el('textarea', { rows: 3, maxlength: 500, placeholder: 'Say something about it' });
  const ai = el('input', { type: 'checkbox' });
  const bar = el('progress', { max: 1, value: 0, hidden: true });
  const status = el('p', { class: 'muted' });
  page('Upload a video', el('form', { class: 'card narrow', onsubmit: act(async () => {
    const f = file.files[0];
    if (f.size > state.maxUploadMb * 1024 * 1024) throw new Error(`Videos can be at most ${state.maxUploadMb} MB`);
    const { id } = await api('POST', '/api/uploads', { caption: caption.value, isAi: ai.checked, size: f.size, filename: f.name });
    bar.hidden = false; status.textContent = 'Uploading…';
    const done = await upload(`/api/uploads/${id}/file`, 'PUT', f, { 'X-Velt': '1' }, (p) => { bar.value = p; });
    const cf = done.cloudflare;
    if (cf) {
      status.textContent = 'Saved. Copying to Cloudflare…'; bar.value = 0;
      try {
        if (cf.kind === 'stream') {
          const form = new FormData(); form.append('file', f);
          await upload(cf.url, 'POST', form, {}, (p) => { bar.value = p; });
        } else await upload(cf.url, 'PUT', f, { 'Content-Type': cf.contentType }, (p) => { bar.value = p; });
        await api('POST', `/api/videos/${id}/cloudflare-complete`, {});
      } catch (err) { toast(`Cloudflare copy failed, playing the local copy. ${err.message}`); }
    }
    toast('Posted');
    go(`#/v/${id}`);
  }) },
    field(`Video (mp4, webm or mov, up to ${state.maxVideoSeconds} seconds and ${state.maxUploadMb} MB)`, file),
    field('Caption', caption),
    el('label', { class: 'check' }, ai, 'AI video (shows a small label)'),
    bar, status, el('button', {}, 'Post')));
};

pages.u = async (name) => {
  const p = await api('GET', `/api/users/${encodeURIComponent(name)}`);
  const u = p.user;
  const toggle = (label, fn) => el('button', { class: label === 'Follow' ? '' : 'ghost', onclick: act(async () => { if (needLogin()) return; await fn(); await render(); }) }, label);
  const stat = (n, one, many) => el('div', {}, el('strong', {}, n), ' ', n === 1 ? one : many);
  page(null,
    el('header', { class: 'profile' },
      el('span', { class: 'ring big-ring' }, avatar(u, 86)),
      el('div', { class: 'who' },
        el('h1', {}, u.username, u.isBot ? el('span', { class: 'tag' }, 'BOT') : null, u.banned ? el('span', { class: 'tag' }, 'BANNED') : null),
        el('div', { class: 'stats' }, stat(p.videos.length, 'post', 'posts'), stat(p.followers, 'follower', 'followers'), stat(p.followingCount, 'following', 'following'))),
      el('div', { class: 'about' },
        el('strong', {}, u.displayName),
        el('p', {}, u.bio),
        u.website ? el('a', { href: u.website, rel: 'noopener noreferrer nofollow', target: '_blank' }, u.website) : null),
      el('div', { class: 'row wrap buttons' }, p.isMe
        ? [el('a', { class: 'button ghost', href: '#/settings' }, 'Edit profile'), el('a', { class: 'button ghost', href: '#/studio' }, 'Studio')]
        : [p.blocked ? null : toggle(p.following ? 'Unfollow' : 'Follow', () => api(p.following ? 'DELETE' : 'POST', `/api/users/${u.username}/follow`, {})),
          el('a', { class: 'button ghost', href: `#/chat/${u.username}` }, 'Message'),
          u.isBot ? null : toggle('Tip', async () => {
            const v = await ask(`Tip @${u.username}`, [{ name: 'amount', label: 'Amount in dollars', required: true }], 'Send tip');
            if (v) { await api('POST', '/api/wallet/tip', { to: u.username, amount: v.amount }); toast('Tip sent'); }
          }),
          toggle(p.blocked ? 'Unblock' : 'Block', () => api(p.blocked ? 'DELETE' : 'POST', `/api/users/${u.username}/block`, {})),
          el('button', { class: 'ghost', onclick: act(() => report('user', u.id)) }, 'Report')])),
    el('div', { class: 'tabline' }, icon('grid'), 'Videos'),
    p.videos.length ? grid(p.videos) : el('p', { class: 'muted center' }, 'No videos yet.'));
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
  const { users: blocked } = await api('GET', '/api/blocks');
  page('Edit profile',
    el('form', { class: 'card narrow', onsubmit: act(async () => {
      await api('PATCH', '/api/profile', Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value])));
      if (pic.files[0]) await api('PUT', '/api/profile/avatar', pic.files[0]);
      await refresh(); toast('Saved'); go(`#/u/${state.me.username}`);
    }) }, field('Username', inputs.username), field('Display name', inputs.displayName), field('Bio', inputs.bio), field('Website', inputs.website),
    field('Avatar (PNG, JPG, GIF, WebP, up to 2 MB)', pic), el('button', {}, 'Save')),
    el('h2', {}, 'Blocked accounts'),
    blocked.length ? el('div', { class: 'list' }, blocked.map((u) => el('div', { class: 'row' }, userLink(u),
      el('button', { class: 'ghost', onclick: act(async () => { await api('DELETE', `/api/users/${u.username}/block`); await render(); }) }, 'Unblock')))) : el('p', { class: 'muted' }, 'You have not blocked anyone.'),
    el('button', { class: 'ghost', onclick: act(logout) }, 'Log out'));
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
      el('div', { class: 'grow' }, el('strong', {}, `@${c.user.username}`), el('div', { class: 'muted small clip' }, (c.last.mine ? 'You: ' : '') + (c.last.removed ? 'Message removed' : c.last.body))),
      c.unread ? el('b', { class: 'badge' }, c.unread) : null))
      : [el('p', { class: 'muted' }, 'No messages yet. Open a profile and press Message.')]));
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
      m.removed ? el('em', {}, 'Message removed') : m.body,
      el('div', { class: 'small muted' }, when(m.createdAt), !m.mine && !m.removed ? el('button', { class: 'link', onclick: act(() => report('message', m.id)) }, ' Report') : null))));
    box.scrollTop = box.scrollHeight;
  };
  await load();
  page(null, el('h1', {}, userLink(other)), box, el('form', { class: 'row', onsubmit: act(async () => {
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
  page('Notifications', notifications.length ? el('div', { class: 'list' }, notifications.map((n) => el('a', { class: `row item ${n.readAt ? '' : 'unread'}`, href: n.link || '#/notifications' },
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
  page('Wallet',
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

pages.more = () => {
  if (needLogin()) return;
  page('More', el('div', { class: 'list' }, links().filter((l) => l[4]).map(([href, name, label, badge]) =>
    el('a', { class: 'row item', href }, icon(name), el('span', { class: 'grow' }, label), badge ? el('b', { class: 'badge' }, badge) : null))));
};

async function render() {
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

addEventListener('hashchange', render);
// Tapping the tab you are already on reloads it.
for (const bar of [nav, topbar]) bar.addEventListener('click', (e) => { if (e.target.closest('a')?.getAttribute('href') === (location.hash || '#/')) render(); });
render();
