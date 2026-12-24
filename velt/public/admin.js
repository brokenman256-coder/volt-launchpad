import { el, api, act, toast, usd, when, field, table, ask, graphs } from './ui.js';

const main = document.getElementById('main');
const TABS = ['overview', 'monitor', 'insights', 'ads', 'announcements', 'hashtags', 'users', 'videos', 'comments', 'reports', 'reviews', 'payouts', 'security', 'bot', 'settings', 'gmail', 'cloudflare', 'audit', 'backups'];
const show = (title, ...c) => main.replaceChildren(el('h1', {}, title), el('div', {}, c));
const btn = (label, fn, cls = '') => el('button', { class: cls, onclick: act(fn) }, label);
const reasonAsk = async (title, extra = []) => ask(title, [...extra, { name: 'reason', label: 'Reason (required, stored in the audit log)', required: true }]);
const done = async (message) => { toast(message); await render(); };
const code = (v) => el('code', {}, v ?? '');
const searchBox = (value, onSearch) => {
  const input = el('input', { type: 'search', placeholder: 'Search', value });
  return el('form', { class: 'row', onsubmit: act(() => onSearch(input.value)) }, input, el('button', {}, 'Search'));
};

async function adjust(targetType, targetId, metric) {
  const v = await reasonAsk(`Adjust ${metric}`, [{ name: 'delta', label: 'Change by (for example 5 or -3)', type: 'number', required: true }]);
  if (!v) return;
  const r = await api('POST', '/api/admin/adjust', { targetType, targetId, metric, delta: Number(v.delta), reason: v.reason });
  await done(`${metric} now ${r.count}`);
}

const videoActions = (v) => el('div', { class: 'row wrap' },
  el('a', { href: `/#/v/${v.id}` }, 'Watch'),
  v.status === 'active' ? btn('Hide', async () => { const a = await reasonAsk('Hide video'); if (a) { await api('POST', `/api/admin/videos/${v.id}/hide`, a); await done('Hidden'); } }) : btn('Restore', async () => { await api('POST', `/api/admin/videos/${v.id}/restore`, {}); await done('Restored'); }),
  v.status !== 'deleted' ? btn('Delete', async () => { const a = await reasonAsk('Delete video'); if (a) { await api('POST', `/api/admin/videos/${v.id}/delete`, a); await done('Deleted'); } }, 'danger') : null,
  v.status === 'active' ? btn(v.featured ? 'Unfeature' : 'Feature', async () => { await api('POST', `/api/admin/videos/${v.id}/feature`, { featured: !v.featured }); await done('Saved'); }, 'ghost') : null,
  btn('± Likes', () => adjust('video', v.id, 'likes'), 'ghost'), btn('± Views', () => adjust('video', v.id, 'views'), 'ghost'), btn('± Dislikes', () => adjust('video', v.id, 'dislikes'), 'ghost'));
const videoTable = (videos) => table(['Id', 'Creator', 'Caption', 'State', 'Likes', 'Dislikes', 'Views', 'Actions'],
  videos.map((v) => [v.id, `@${v.creator.username}`, `${v.kind === 'video' ? 'reel' : v.kind}: ${v.caption}`, v.status + (v.featured ? ' ★' : '') + (v.ai ? ' · AI' : ''), v.likes, v.dislikes, v.views, videoActions(v)]));

const userActions = (u) => el('div', { class: 'row wrap' },
  el('a', { href: `#users/${u.id}` }, 'Open'),
  u.banned
    ? btn('Unban', async () => { const a = await ask(`Unban @${u.username}`, [{ name: 'reason', label: 'Reason (optional)' }]); if (a) { await api('POST', `/api/admin/users/${u.id}/unban`, a); await done('Unbanned'); } })
    : u.role === 'admin' ? null : btn('Ban', async () => { const a = await reasonAsk(`Ban @${u.username}`); if (a) { await api('POST', `/api/admin/users/${u.id}/ban`, a); await done('Banned'); } }, 'danger'),
  u.twoFactor ? btn('Turn off 2-step', async () => { const a = await reasonAsk(`Turn off two-step login for @${u.username}`); if (a) { await api('POST', `/api/admin/users/${u.id}/2fa-off`, a); await done('Turned off'); } }, 'ghost') : null,
  u.role === 'admin' ? null : btn(u.mutedUntil ? 'Unmute' : 'Mute', async () => {
    const a = await reasonAsk(u.mutedUntil ? `Unmute @${u.username}` : `Mute @${u.username}`, u.mutedUntil ? [] : [{ name: 'hours', label: 'For how many hours', type: 'number', value: 24, required: true }]);
    if (a) { await api('POST', `/api/admin/users/${u.id}/mute`, { hours: u.mutedUntil ? 0 : Number(a.hours), reason: a.reason }); await done('Saved'); }
  }, 'ghost'),
  btn('Log out', async () => { await api('POST', `/api/admin/users/${u.id}/logout`, {}); await done('Logged out on every device'); }, 'ghost'),
  u.isBot || u.banned ? null : btn(u.role === 'admin' ? 'Remove admin' : 'Make admin', async () => {
    if (!(await ask(`${u.role === 'admin' ? 'Remove admin from' : 'Make'} @${u.username}${u.role === 'admin' ? '' : ' an admin'}?`, []))) return;
    await api('POST', `/api/admin/users/${u.id}/role`, { role: u.role === 'admin' ? 'user' : 'admin' }); await done('Saved');
  }, 'ghost'));

// Ad form shared by "new" and "edit".
function adForm(ad) {
  const f = { name: el('input', { required: true, maxlength: 60 }), advertiser: el('input', { required: true, maxlength: 60 }), headline: el('input', { required: true, maxlength: 120 }),
    link: el('input', { placeholder: 'https://', maxlength: 200 }), startAt: el('input', { type: 'datetime-local' }), endAt: el('input', { type: 'datetime-local' }), maxViews: el('input', { type: 'number', min: 0 }) };
  const local = (ms) => (ms ? new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');
  if (ad) Object.assign(f.name, { value: ad.name }), f.advertiser.value = ad.advertiser, f.headline.value = ad.headline, f.link.value = ad.link, f.startAt.value = local(ad.startAt), f.endAt.value = local(ad.endAt), f.maxViews.value = ad.maxViews || '';
  const where = { home: el('input', { type: 'checkbox', checked: ad ? ad.placements.includes('home') : true }), flow: el('input', { type: 'checkbox', checked: ad ? ad.placements.includes('flow') : true }) };
  const file = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp,video/mp4,video/webm,video/quicktime', required: !ad });
  return el('form', { class: 'card narrow', onsubmit: act(async () => {
    const time = (i) => (i.value ? new Date(i.value).getTime() : null);
    const body = { name: f.name.value, advertiser: f.advertiser.value, headline: f.headline.value, link: f.link.value, maxViews: Number(f.maxViews.value) || 0,
      startAt: time(f.startAt), endAt: time(f.endAt), placements: Object.keys(where).filter((k) => where[k].checked) };
    const id = ad ? ad.id : (await api('POST', '/api/admin/ads', body)).id;
    if (ad) await api('PATCH', `/api/admin/ads/${id}`, body);
    if (file.files[0]) await api('PUT', `/api/admin/ads/${id}/file`, file.files[0]);
    if (!ad) await api('PATCH', `/api/admin/ads/${id}`, { status: 'active' });
    await done(ad ? 'Ad saved' : 'Ad is running');
  }) }, el('h3', {}, ad ? `Edit “${ad.name}”` : 'New ad'), field('Your name for it (only you see this)', f.name), field('Advertiser shown to people', f.advertiser), field('Headline', f.headline),
  field('Link (opens when “Learn more” is pressed)', f.link), field(ad ? 'Replace picture or video' : 'Picture or video', file),
  el('label', { class: 'check' }, where.home, 'Show in Home'), el('label', { class: 'check' }, where.flow, 'Show in Flow (videos)'),
  field('Start (empty = now)', f.startAt), field('End (empty = no end)', f.endAt), field('Stop after this many views (0 = no limit)', f.maxViews),
  el('button', {}, ad ? 'Save changes' : 'Create and start'));
}

/** One measure over 14 days: single hue, value on hover, total as the headline. */
function barChart(label, days, values) {
  const W = 300, H = 110, top = 6, base = H - 16, step = W / values.length, max = Math.max(1, ...values);
  const readout = el('div', { class: 'muted small' }, `Highest day: ${Math.max(0, ...values)}`);
  const bars = values.map((v, i) => {
    const h = v ? Math.max(3, (v / max) * (base - top)) : 0, x = i * step + 1, w = step - 2, r = Math.min(4, h, w / 2);
    const show = () => { readout.textContent = `${days[i].slice(5)}: ${v}`; };
    return el('g', { class: 'col', onmouseenter: show, onclick: show },
      el('rect', { x: i * step, y: 0, width: step, height: base, class: 'hit' }),
      h ? el('path', { class: 'bar', d: `M${x} ${base}v${-(h - r)}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}v${h - r}z` }) : null);
  });
  return el('div', { class: 'card chart' }, el('h3', {}, label), el('div', { class: 'big' }, values.reduce((a, b) => a + b, 0)), el('div', { class: 'muted small' }, 'last 14 days'),
    el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${label} per day, last 14 days` }, el('line', { x1: 0, x2: W, y1: base, y2: base, class: 'axis' }), bars,
      el('text', { x: 0, y: H - 3, class: 'lbl' }, days[0].slice(5)), el('text', { x: W, y: H - 3, class: 'lbl', 'text-anchor': 'end' }, days.at(-1).slice(5))), readout);
}

const views = {
  async ads() {
    const d = await api('GET', '/api/admin/ads');
    const every = el('input', { type: 'number', min: 2, max: 50, value: d.every });
    const editor = el('div', {}, adForm());
    const preview = (a) => (!a.src ? '—' : a.mime.startsWith('video/') ? el('video', { src: a.src, class: 'ad-thumb', muted: true, controls: true }) : el('img', { src: a.src, class: 'ad-thumb', alt: a.headline }));
    show('Ads',
      el('div', { class: 'card' },
        el('strong', {}, d.enabled ? 'Ads are ON' : 'Ads are OFF: nobody sees any ad'), ' ',
        btn(d.enabled ? 'Turn all ads off' : 'Turn ads on', async () => { await api('PUT', '/api/admin/settings', { ads_enabled: d.enabled ? 0 : 1 }); await done('Saved'); }, d.enabled ? 'danger' : ''),
        el('form', { class: 'row wrap', onsubmit: act(async () => { await api('PUT', '/api/admin/settings', { ads_every_n_posts: Number(every.value) }); await done('Saved'); }) }, el('span', {}, 'Show one ad after every'), every, el('span', {}, 'posts'), el('button', { class: 'ghost' }, 'Save')),
        el('p', { class: 'muted' }, 'A view counts once per person per ad per day. Your own views and clicks as admin are never counted. Collect payment from advertisers yourself.')),
      d.ads.length ? table(['Ad', 'Preview', 'State', 'Views', 'Clicks', 'Click rate', 'Hidden by', 'Last 14 days (views/clicks)', 'Actions'], d.ads.map((a) => [
        el('div', {}, el('strong', {}, a.name), el('div', { class: 'muted small' }, `${a.advertiser} · ${a.placements.join(' + ')}`), el('div', { class: 'small' }, a.link)),
        preview(a), a.state, a.views + (a.maxViews ? ` / ${a.maxViews}` : ''), a.clicks, `${a.ctr}%`,
        a.hides.map((h) => `${h.reason || 'no reason'}: ${h.n}`).join(', ') || '0',
        a.daily.map((x) => `${x.day.slice(5)}: ${x.views}/${x.clicks}`).join(', ') || '—',
        el('div', { class: 'row wrap' },
          btn(a.status === 'active' ? 'Pause' : 'Start', async () => { await api('PATCH', `/api/admin/ads/${a.id}`, { status: a.status === 'active' ? 'paused' : 'active' }); await done('Saved'); }),
          btn('Edit', async () => { editor.replaceChildren(adForm(a)); editor.scrollIntoView({ behavior: 'smooth' }); }, 'ghost'),
          btn('Delete', async () => { if (await ask(`Delete “${a.name}”?`, [])) { await api('DELETE', `/api/admin/ads/${a.id}`); await done('Deleted'); } }, 'danger'))])) : el('p', { class: 'muted' }, 'No ads yet. Create one below.'),
      editor);
  },

  async monitor(_, ran) {
    const d = ran || await api('GET', '/api/admin/monitor');
    const word = el('input', { required: true, minlength: 2, maxlength: 60, placeholder: 'word or link to watch for' });
    const words = async (value, remove) => { await api('PUT', '/api/admin/watch-words', { word: value, remove }); await done('Saved'); };
    show('Monitor',
      el('div', { class: 'row wrap' }, btn('Check now', async () => views.monitor('', await api('POST', '/api/admin/monitor/run', {}))), el('span', { class: 'muted' }, d.at ? `Last check ${when(d.at)}` : 'Not checked yet')),
      d.repairs.length ? el('p', {}, `Repaired: ${d.repairs.join('; ')}`) : null,
      table(['Check', 'State', 'Detail'], d.checks.map((c) => [c.name, c.ok ? 'OK' : '⚠️ PROBLEM', c.detail])),
      el('h3', {}, 'Flags to look at'),
      d.flags.length ? table(['When', 'Kind', 'User', 'Detail', ''], d.flags.map((f) => [when(f.createdAt), f.kind, f.username ? el('a', { href: `#users/${f.userId}` }, `@${f.username}`) : '—', f.detail,
        btn('Dismiss', async () => { await api('POST', `/api/admin/flags/${f.id}/dismiss`, {}); await done('Dismissed'); }, 'ghost')])) : el('p', { class: 'muted' }, 'Nothing flagged.'),
      el('h3', {}, 'Watched words'),
      el('form', { class: 'row', onsubmit: act(async () => words(word.value)) }, word, el('button', {}, 'Add')),
      el('div', { class: 'row wrap' }, d.words.map((w) => btn(`${w} ✕`, () => words(w, true), 'ghost'))),
      el('h3', {}, 'Your plugins'),
      d.plugins.length ? table(['File', 'Name', 'State'], d.plugins.map((p) => [p.file, p.name, p.error || 'running'])) : el('p', { class: 'muted' }, 'None. Add .js files to the velt/plugins folder and restart.'),
      d.browserErrors.length ? [el('h3', {}, 'Errors seen in browsers'), table(['Last seen', 'Screen', 'Message', 'Times'], d.browserErrors.map((e) => [when(e.at), e.where, e.message, e.times]))] : null,
      el('p', {}, btn('Download debug report', async () => {
        el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' })), download: 'velt-debug-report.json' }).click();
      }, 'ghost')),
      d.errors.length ? [el('h3', {}, 'Recent errors'), table(['When', 'Where', 'Message'], d.errors.map((e) => [when(e.at), e.where, e.message]))] : null);
  },

  async insights() {
    const d = await api('GET', '/api/admin/insights');
    const mins = (s) => `${Math.round(s / 60)} min`;
    show('Insights (last 7 days)',
      el('h3', {}, 'Screen time by day'),
      table(['Day', 'People', 'Total', 'Average per person'], d.days.map((x) => [x.day, x.people, mins(x.seconds), mins(x.seconds / x.people)])),
      el('h3', {}, 'Who spends the most time'),
      table(['User', 'Days active', 'Total', 'Per active day'], d.users.map((u) => [el('a', { href: `#users/${u.id}` }, `@${u.username}`), u.days, mins(u.seconds), mins(u.seconds / u.days)])),
      el('h3', {}, 'Posts that hold attention'),
      table(['Post', 'Creator', 'People', 'Time on screen', 'Average watched'], d.posts.map((p) => [el('a', { href: `/#/v/${p.id}` }, p.caption || `#${p.id}`), `@${p.username}`, p.people, mins(p.ms / 1000), `${p.percent}%`])));
  },

  async hashtags() {
    const { tags } = await api('GET', '/api/admin/tags');
    const name = el('input', { required: true, maxlength: 50, placeholder: 'hashtag' });
    const set = async (tag, rule) => { await api('PUT', `/api/admin/tags/${encodeURIComponent(tag)}`, { rule }); await done('Saved'); };
    show('Hashtags',
      el('p', { class: 'muted' }, 'Pinned tags show first in Trending. Blocked tags leave Trending, search by tag and the For You feed; the posts stay on their profile.'),
      el('form', { class: 'row wrap', onsubmit: act(async (e) => set(name.value, e.submitter.value)) }, name, el('button', { value: 'pinned' }, 'Pin'), el('button', { value: 'blocked', class: 'danger' }, 'Block')),
      table(['Tag', 'Posts', 'Rule', 'Actions'], tags.map((t) => [`#${t.tag}`, t.posts, t.rule || '', el('div', { class: 'row wrap' },
        t.rule ? btn('Clear', () => set(t.tag, null), 'ghost') : [btn('Pin', () => set(t.tag, 'pinned'), 'ghost'), btn('Block', () => set(t.tag, 'blocked'), 'danger')])])));
  },

  async announcements() {
    const { announcements } = await api('GET', '/api/admin/announcements');
    const message = el('textarea', { rows: 3, maxlength: 300, required: true });
    show('Announcements',
      el('form', { class: 'card narrow', onsubmit: act(async () => { await api('POST', '/api/admin/announcements', { text: message.value }); await done('Everyone will see it on Home'); }) },
        field('Message for everyone (replaces the current one)', message), el('button', {}, 'Publish')),
      table(['Message', 'Published', 'State'], announcements.map((a) => [a.text, when(a.createdAt),
        a.endedAt ? 'ended' : btn('End now', async () => { await api('POST', `/api/admin/announcements/${a.id}/end`, {}); await done('Ended'); }, 'ghost')])));
  },

  async overview() {
    const o = await api('GET', '/api/admin/overview');
    const tile = (label, value, href) => el('a', { class: 'card', href }, el('h3', {}, label), el('div', { class: 'big' }, value));
    show('Overview',
      o.proxyWarning ? el('div', { class: 'card warn' }, el('strong', {}, 'Velt is behind a proxy or tunnel but does not trust it. '), 'All visitors look like one IP, so the security bot will ban real people. Stop Velt, set VELT_TRUST_PROXY=1 and start it again.') : null,
      o.cloudflare ? null : el('div', { class: 'card warn' }, el('strong', {}, 'Cloudflare not connected. '), 'Videos are stored and played from this computer. ', el('a', { href: '#cloudflare' }, 'Set it up')),
      el('div', { class: 'charts' }, [['New accounts', 'signups'], ['Counted views', 'views'], ['New posts', 'posts'], ['Minutes in the app', 'minutes']].map(([label, key]) => barChart(label, o.daily.days, o.daily[key]))),
      el('div', { class: 'cards' }, tile('Users', o.users, '#users'), tile('Posts & stories', o.videos, '#videos'), tile('Comments', o.comments, '#comments'), tile('Messages', o.messages, '#overview'),
        tile('Open reports', o.openReports, '#reports'), tile('Review requests', o.openReviews, '#reviews'), tile('Pending payouts', o.pendingPayouts, '#payouts'),
        tile('Available balances', usd(o.totalAvailable), '#users'), tile('Locked balances', usd(o.totalLocked), '#payouts')),
      el('details', {}, el('summary', {}, 'Show the chart numbers as a table'),
        table(['Day', 'New accounts', 'Views', 'Posts', 'Minutes'], o.daily.days.map((d, i) => [d, o.daily.signups[i], o.daily.views[i], o.daily.posts[i], o.daily.minutes[i]]))));
  },

  async users(id, q = '') {
    if (id) return views.user(id);
    const { users } = await api('GET', `/api/admin/users?q=${encodeURIComponent(q)}`);
    show('Users', searchBox(q, (value) => views.users('', value)),
      table(['User', 'Name', 'Role', 'State', 'Followers', 'Available', 'Locked', 'Signup IP', 'Actions'],
        users.map((u) => [`@${u.username}`, u.displayName, u.isBot ? 'bot' : u.role, u.banned ? 'banned' : 'ok', u.followers, usd(u.available), usd(u.locked), u.signupIp || '', userActions(u)])));
  },

  async user(id) {
    const d = await api('GET', `/api/admin/users/${id}`);
    const u = d.user;
    const inputs = { username: el('input', { value: u.username }), displayName: el('input', { value: u.displayName }), bio: el('textarea', { rows: 2 }), website: el('input', { value: u.website }), password: el('input', { type: 'password', autocomplete: 'new-password' }) };
    inputs.bio.value = u.bio;
    // Chats stay locked until the admin gives a reason and a two-step code; records need the order's details.
    const chats = el('div', {});
    const unlock = async () => {
      const a = await ask(`Open @${u.username}'s chats`, [{ name: 'reason', label: 'Why (stored in the audit log)', required: true }, { name: 'code', label: 'Your own 6-digit two-step code', required: true }], 'Open');
      if (!a) return false;
      await api('POST', `/api/admin/users/${u.id}/chats/open`, a);
      return true;
    };
    const showChats = async () => {
      const r = await api('GET', `/api/admin/users/${u.id}/chats`);
      const thread = el('div', {});
      chats.replaceChildren(r.chats.length ? el('div', { class: 'row wrap' }, r.chats.map((c) => btn(`@${c.user.username} (${c.messages})`, async () => {
        const t = await api('GET', `/api/admin/users/${u.id}/chats/${c.user.id}`);
        thread.replaceChildren(table(['When', 'From', 'Message'], t.messages.map((m) => [when(m.createdAt), m.fromId === u.id ? `@${u.username}` : `@${t.other.username}`,
          `${m.body}${m.postId ? ` [shared post #${m.postId}]` : ''}${m.removedAt ? ' (removed)' : ''}`])));
      }, 'ghost'))) : el('p', { class: 'muted' }, 'No chats.'), thread);
    };
    const produce = async () => {
      const a = await ask(`Records for a legal order: @${u.username}`, [{ name: 'authority', label: 'Authority that sent the order', required: true }, { name: 'reference', label: 'Order reference number', required: true },
        { name: 'reason', label: 'What the order asks for', type: 'textarea', required: true }, { name: 'messages', label: 'Include private messages (open the chats first)', type: 'checkbox' }], 'Make the file');
      if (!a) return;
      const data = await api('POST', `/api/admin/users/${u.id}/records`, a);
      const link = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })), download: `records-${u.username}-${a.reference.replace(/\W+/g, '-')}.json` });
      link.click(); toast('File downloaded');
    };
    show(`@${u.username}`, userActions(u),
      el('div', { class: 'card' }, el('h3', {}, 'Private messages and legal requests'),
        el('p', { class: 'muted' }, 'Read chats only for a safety report or a legal duty. Each opening and each chat read is logged for good.'),
        el('div', { class: 'row wrap' }, btn('Open chats', async () => { if (await unlock()) await showChats(); }), btn('Records for a legal order', produce, 'ghost')), chats),
      el('div', { class: 'cards' },
        el('form', { class: 'card', onsubmit: act(async () => {
          const body = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value]));
          if (!body.password) delete body.password;
          await api('PATCH', `/api/admin/users/${u.id}`, body); await done('Profile saved');
        }) }, el('h3', {}, 'Profile'), field('Username', inputs.username), field('Display name', inputs.displayName), field('Bio', inputs.bio), field('Website', inputs.website), field('New password (leave blank to keep)', inputs.password), el('button', {}, 'Save')),
        el('section', { class: 'card' }, el('h3', {}, 'Wallet'), el('p', {}, `Available ${usd(d.wallet.available)} · Locked ${usd(d.wallet.locked)}`),
          el('div', { class: 'row' }, ['credit', 'debit'].map((direction) => btn(direction === 'credit' ? 'Credit' : 'Debit', async () => {
            const v = await reasonAsk(`${direction} @${u.username}`, [{ name: 'amount', label: 'Dollars', required: true }]);
            if (v) { await api('POST', `/api/admin/users/${u.id}/wallet`, { ...v, direction }); await done('Ledger row added'); }
          }))),
          el('h3', {}, 'Followers'), el('p', {}, u.followers), btn('± Followers', () => adjust('user', u.id, 'followers'), 'ghost'))),
      el('h2', {}, 'Ledger'), table(['Time', 'Id', 'Reason', 'Balance', 'Amount', 'Related', 'Note'], d.wallet.ledger.map((l) => [when(l.createdAt), l.id, l.reason, l.bucket, usd(l.amount), l.refType ? `${l.refType} #${l.refId}` : '', l.note])),
      el('h2', {}, 'Videos'), videoTable(d.videos),
      el('h2', {}, 'Recent activity (IP and time)'), table(['Time', 'Action', 'Target', 'IP'], d.recent.map((r) => [when(r.createdAt), r.type, r.targetId ?? '', r.ip])),
      el('h2', {}, 'Current likes and follows'), table(['Time', 'What', 'IP'], [...d.engagement.likes.map((l) => [when(l.createdAt), `${l.kind} video #${l.videoId}`, l.ip]), ...d.engagement.follows.map((f) => [when(f.createdAt), `follows user #${f.userId}`, f.ip])]),
      el('h2', {}, 'Studio (last 28 days)'), graphs(d.studio));
  },

  async videos(_, q = '') {
    const { videos } = await api('GET', `/api/admin/videos?q=${encodeURIComponent(q)}`);
    show('Videos', searchBox(q, (value) => views.videos('', value)), videoTable(videos));
  },

  async comments(_, q = '') {
    const { comments } = await api('GET', `/api/admin/comments?q=${encodeURIComponent(q)}`);
    show('Comments', searchBox(q, (value) => views.comments('', value)),
      table(['Time', 'User', 'Comment', 'Video', 'IP', 'Action'], comments.map((c) => [when(c.createdAt), `@${c.username}`, c.body, el('a', { href: `/#/v/${c.videoId}` }, `#${c.videoId}`), c.ip,
        c.deletedAt ? 'deleted' : btn('Delete', async () => { const a = await reasonAsk('Delete comment'); if (a) { await api('POST', `/api/admin/comments/${c.id}/delete`, a); await done('Deleted'); } }, 'danger')])));
  },

  async reports(id) {
    if (id) {
      const { report: r, content } = await api('GET', `/api/admin/reports/${id}`);
      const close = (action, label) => btn(label, async () => { const a = await reasonAsk(label); if (a) { await api('POST', `/api/admin/reports/${r.id}/close`, { action, ...a }); toast('Case closed'); location.hash = '#reports'; } }, action === 'ban' || action === 'remove' ? 'danger' : '');
      return show(`Case ${r.caseNo}`,
        el('div', { class: 'card' },
          el('p', {}, `Status: ${r.status.replace('_', ' ')} · Reason: ${r.reason}`),
          el('p', {}, 'Reporter: ', el('a', { href: `#users/${r.reporter.id}` }, `@${r.reporter.username}`), ' · Reported: ', el('a', { href: `#users/${r.targetUser.id}` }, `@${r.targetUser.username}`)),
          el('p', {}, `Note: ${r.note || 'none'}`),
          el('h3', {}, `Reported ${r.targetType} (as reported)`), el('blockquote', {}, r.snapshot),
          r.targetType === 'video' && content ? (content.mime?.startsWith('image/') ? el('img', { src: `/media/video/${r.targetId}`, class: 'preview', alt: 'Reported photo' }) : el('video', { src: `/media/video/${r.targetId}`, controls: true, class: 'preview' })) : null,
          content?.body ? el('p', {}, `Current text: ${content.body}`) : null,
          ['open', 'in_review'].includes(r.status)
            ? el('div', { class: 'row wrap' }, close('remove', r.targetType === 'user' ? 'Clear profile content' : 'Remove content'), close('ban', 'Ban user'), close('action_taken', 'Mark action taken'), close('dismiss', 'Dismiss'))
            : el('p', {}, `Closed: ${r.action}. ${r.resolution}`)));
    }
    const { reports } = await api('GET', '/api/admin/reports');
    show('Reports', table(['Case', 'When', 'About', 'Reason', 'Reporter', 'Reported', 'Status', ''],
      reports.map((r) => [r.caseNo, when(r.createdAt), r.targetType, r.reason, `@${r.reporter.username}`, `@${r.targetUser.username}`, r.status.replace('_', ' '), el('a', { href: `#reports/${r.id}` }, 'Open')])));
  },

  async reviews() {
    const { reviews } = await api('GET', '/api/admin/reviews');
    const describe = (q) => {
      const d = q.decision;
      if (q.type === 'ban') return `Ban (${d.source}): ${d.reason}`;
      if (q.type === 'removal') return `${d.action} ${d.target_type} #${d.target_id}: ${d.reason}`;
      if (q.type === 'adjustment') return `${d.metric} ${d.delta > 0 ? '+' : ''}${d.delta} on ${d.target_type} #${d.target_id}: ${d.reason}`;
      return `Report ${d.case_no} closed (${d.action}): ${d.resolution}`;
    };
    const decide = (q, decision) => btn(decision === 'uphold' ? 'Uphold' : 'Overturn', async () => {
      const v = await ask(`${decision} this decision?`, [{ name: 'response', label: 'Message to the user (required)', required: true }]);
      if (v) { await api('POST', `/api/admin/reviews/${q.id}`, { decision, ...v }); await done('Review closed'); }
    }, decision === 'uphold' ? 'ghost' : '');
    show('Review requests', table(['When', 'User', 'Decision', 'Why it should change', 'Status'],
      reviews.map((q) => [when(q.createdAt), `@${q.user.username}`, describe(q), q.body, q.status === 'open' ? el('div', { class: 'row' }, decide(q, 'uphold'), decide(q, 'overturn')) : `${q.status}: ${q.response}`])));
  },

  async payouts() {
    const { payouts } = await api('GET', '/api/admin/payouts');
    const actions = (p) => el('div', { class: 'row wrap' },
      p.status === 'requested' ? btn('Approve', async () => { await api('POST', `/api/admin/payouts/${p.id}/approve`, {}); await done('Approved. Now send the USDT from your own wallet.'); }) : null,
      p.status === 'under_review' ? btn('Mark sent', async () => {
        const v = await ask(`Send ${usd(p.amount - p.fee).slice(1)} USDT on ${p.network} first`, [{ name: 'txHash', label: 'Transaction hash', required: true }], 'Mark sent');
        if (v) { await api('POST', `/api/admin/payouts/${p.id}/sent`, v); await done('Marked sent'); }
      }) : null,
      ['requested', 'under_review'].includes(p.status) ? btn('Reject', async () => { const a = await reasonAsk('Reject payout'); if (a) { await api('POST', `/api/admin/payouts/${p.id}/reject`, a); await done('Rejected and refunded'); } }, 'danger') : p.txHash ? code(p.txHash) : p.reason || '');
    show('Payout desk', el('p', { class: 'muted' }, 'Velt never sends crypto. Approve, send the “USDT to send” amount from your own wallet, then paste the transaction hash.'),
      table(['When', 'User', 'Locked', 'Fee', 'USDT to send', 'Network', 'Address', 'Status', 'Actions'],
        payouts.map((p) => [when(p.createdAt), `@${p.username}`, usd(p.amount), usd(p.fee), usd(p.amount - p.fee).slice(1), p.network, code(p.address), p.status.replace('_', ' '), actions(p)])));
  },

  async security() {
    const { events } = await api('GET', '/api/admin/security');
    show('Security log', table(['When', 'Rule', 'Detail', 'Account', 'IP', 'Action'], events.map((e) => [when(e.createdAt), e.rule, e.detail,
      e.userId ? el('a', { href: `#users/${e.userId}` }, `@${e.username}`) : '', e.ip,
      e.bannedAt ? btn('Unban', async () => { const a = await ask(`Unban @${e.username}`, [{ name: 'reason', label: 'Reason (optional)' }]); if (a) { await api('POST', `/api/admin/users/${e.userId}/unban`, a); await done('Unbanned'); } }) : 'not banned'])));
  },

  async bot() {
    const b = await api('GET', '/api/bot');
    const inputs = { username: el('input', { value: b.bot.username }), displayName: el('input', { value: b.bot.displayName }), bio: el('textarea', { rows: 2 }), website: el('input', { value: b.bot.website }) };
    inputs.bio.value = b.bot.bio;
    const enabled = el('input', { type: 'checkbox', checked: b.enabled });
    const pic = el('input', { type: 'file', accept: 'image/*' });
    const rows = el('div', {});
    const addRow = (keyword = '', response = '') => {
      const row = el('div', { class: 'row reply' }, el('input', { value: keyword, placeholder: 'keyword', maxlength: 60 }), el('input', { value: response, placeholder: 'response', maxlength: 500 }));
      row.append(el('button', { type: 'button', class: 'ghost', onclick: () => row.remove() }, 'Remove'));
      rows.append(row);
    };
    b.replies.forEach((r) => addRow(r.keyword, r.response));
    const order = { username: el('input', { required: true }), newUsername: el('input', {}), displayName: el('input', {}), bio: el('textarea', { rows: 2 }), website: el('input', {}) };
    const orderPic = el('input', { type: 'file', accept: 'image/*' });
    show('Bot', el('div', { class: 'cards' },
      el('form', { class: 'card', onsubmit: act(async () => {
        const replies = [...rows.children].map((r) => { const [k, v] = r.querySelectorAll('input'); return { keyword: k.value, response: v.value }; }).filter((r) => r.keyword || r.response);
        await api('PUT', '/api/bot', { ...Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value])), enabled: enabled.checked, replies });
        if (pic.files[0]) await api('PUT', `/api/bot/avatar/${inputs.username.value.toLowerCase()}`, pic.files[0]);
        await done('Bot saved');
      }) }, el('h3', {}, 'The bot account'), el('label', { class: 'check' }, enabled, 'Bot is on'), field('Username', inputs.username), field('Display name', inputs.displayName), field('Bio', inputs.bio), field('Website', inputs.website), field('Avatar', pic),
        el('h3', {}, 'Keyword replies (sent when someone messages the bot)'), rows, el('button', { type: 'button', class: 'ghost', onclick: () => addRow() }, 'Add reply'), el('button', {}, 'Save bot')),
      el('form', { class: 'card', onsubmit: act(async () => {
        const body = Object.fromEntries(Object.entries(order).map(([k, i]) => [k, i.value]));
        let name = body.username;
        if (body.newUsername || body.displayName || body.bio || body.website) name = (await api('POST', '/api/bot/order', body)).user.username;
        else if (!orderPic.files[0]) throw new Error('Tell the bot what to change');
        if (orderPic.files[0]) await api('PUT', `/api/bot/avatar/${encodeURIComponent(name)}`, orderPic.files[0]);
        await done('The bot made the change. It is in the audit log.');
      }) }, el('h3', {}, 'Order the bot to change a profile'), el('p', { class: 'muted small' }, 'Leave a field blank to keep it.'),
        field('Which user (username)', order.username), field('New username', order.newUsername), field('New display name', order.displayName), field('New bio', order.bio), field('New website', order.website), field('New avatar', orderPic), el('button', {}, 'Order the bot'))));
  },

  async settings() {
    const { settings } = await api('GET', '/api/admin/settings');
    const LABELS = {
      site_name: 'Site name', maintenance_mode: 'Maintenance mode (1 = on)', earn_rate_cents_per_1000: 'Earn rate: cents per 1,000 views', min_payout_cents: 'Minimum payout (cents)', payout_fee_cents: 'Payout fee (cents)',
      max_upload_mb: 'Max upload size (MB)', max_video_seconds: 'Max video length (seconds)', backup_interval_hours: 'Backup every N hours', ads_enabled: 'Ads (1 = on)', feed_weight_topics: 'Feed: pull of liked topics (100 = normal)', feed_weight_creator: 'Feed: pull of liked creators', feed_weight_popular: 'Feed: pull of popular posts', feed_weight_fresh: 'Feed: pull of new posts', feed_weight_now: 'Feed: pull of what they are into right now', flow_autonext: 'Flow: play next video automatically (1 = on)', earn_min_followers: 'Earning: followers needed', earn_min_views: 'Earning: counted views needed', earn_daily_budget_cents: 'Earning: daily budget for views in cents (0 = no limit)', monitor_minutes: 'Monitor: check every N minutes', mon_accounts_per_ip: 'Monitor: flag this many accounts on one network', mon_repeat_comments: 'Monitor: flag a comment repeated this many times', signups_open: 'Allow new sign-ups (1 = yes)', uploads_enabled: 'Allow posting (1 = yes)', comments_enabled: 'Allow comments (1 = yes)', chat_enabled: 'Allow messages (1 = yes)', payments_enabled: 'Allow tips, unlocks and withdrawal requests (1 = yes)', ads_every_n_posts: 'Show one ad after every N posts', foryou_discovery_percent: 'For You: % of feed outside the person’s taste (0 = none while matches last)',
      sec_like_max: 'Ban above this many likes per window', sec_dislike_max: 'Ban above this many dislikes per window', sec_follow_max: 'Ban above this many follows per window', sec_ip_multiplier: 'Per-IP limit = account limit ×',
      sec_window_seconds: 'Window (seconds)', sec_new_account_hours: 'Account is “brand new” for (hours)', sec_new_burst_max: 'New account: ban above this many likes+follows per window',
      sec_signup_max_per_ip: 'Ban signups above this many per IP', sec_signup_window_minutes: 'Signup window (minutes)', sec_login_fail_max: 'Failed logins that lock an account', sec_login_fail_ip_max: 'Failed logins that block an IP', sec_login_window_minutes: 'Failed-login window (minutes)',
      sec_ring_size: 'Ring: brand-new accounts liked/followed by one new account', sec_ring_window_minutes: 'Ring window (minutes)',
    };
    const inputs = Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, el('input', { type: typeof v === 'number' ? 'number' : 'text', value: v, required: true })]));
    show('Settings', el('form', { class: 'card narrow', onsubmit: act(async () => {
      await api('PUT', '/api/admin/settings', Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.type === 'number' ? Number(i.value) : i.value])));
      await done('Settings saved');
    }) }, Object.entries(inputs).map(([k, i]) => field(LABELS[k] || `Rate limit: ${k.slice(3)} requests per window`, i)), el('button', {}, 'Save settings')));
  },

  async gmail() {
    const c = await api('GET', '/api/admin/mail');
    const address = el('input', { type: 'email', required: true, value: c.address, autocomplete: 'off' });
    const secret = el('input', { type: 'password', autocomplete: 'off', placeholder: c.address ? 'saved (leave blank to keep)' : '16 letters' });
    const link = el('input', { required: true, value: c.address ? c.siteUrl : location.origin });
    show('Gmail sign-in',
      el('div', { class: `card ${c.on ? '' : 'warn'}` }, el('strong', {}, c.on ? `On, sending from ${c.address}` : 'Off'),
        el('p', { class: 'muted' }, 'When on, new accounts need a Gmail, and each login is approved with Yes or No from it. Make an app password in your Google Account (needs 2-Step Verification). Free Gmail sends only a few hundred mails a day.')),
      el('form', { class: 'card narrow', onsubmit: act(async () => {
        await api('PUT', '/api/admin/mail', { address: address.value, appPassword: secret.value, siteUrl: link.value });
        await done('Test mail sent. Gmail sign-in is on.');
      }) }, field('Gmail that sends the mails', address), field('App password', secret), field('Address people use to open this site', link), el('button', {}, 'Save and send a test mail'),
        c.address ? btn('Turn off', async () => { await api('PUT', '/api/admin/mail', { remove: true }); await done('Gmail sign-in is off'); }, 'ghost') : null));
  },

  async cloudflare() {
    const c = await api('GET', '/api/admin/cloudflare');
    const fields = [['accountId', 'Account id'], ['streamToken', 'Stream API token (preferred)'], ['r2AccessKeyId', 'R2 access key id'], ['r2SecretAccessKey', 'R2 secret access key'], ['r2Bucket', 'R2 bucket'], ['r2PublicUrl', 'R2 public URL (optional)']];
    const inputs = Object.fromEntries(fields.map(([k]) => [k, el('input', { type: /Token|Secret/.test(k) ? 'password' : 'text', value: c[k] || '', placeholder: c[`${k}Set`] ? 'saved (leave blank to keep)' : '', autocomplete: 'off' })]));
    show('Cloudflare',
      el('div', { class: `card ${c.mode && c.lastCheck?.ok !== false ? '' : 'warn'}` },
        el('strong', {}, !c.mode ? 'Cloudflare not connected' : c.lastCheck ? (c.lastCheck.ok ? c.lastCheck.message : `Cloudflare not connected: ${c.lastCheck.message}`) : `Configured for ${c.mode === 'stream' ? 'Stream' : 'R2'} (not tested yet)`),
        el('p', { class: 'muted' }, 'Uploads always keep a local copy, so the site works either way. Saved in data/cloudflare.json on this computer only.')),
      el('form', { class: 'card narrow', onsubmit: act(async () => {
        await api('PUT', '/api/admin/cloudflare', Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value])));
        await api('POST', '/api/admin/cloudflare/test', {}).catch((e) => toast(e.message));
        await render();
      }) }, fields.map(([k, label]) => field(label, inputs[k])), el('button', {}, 'Save and test'),
        btn('Disconnect', async () => { await api('PUT', '/api/admin/cloudflare', { clear: fields.map(([k]) => k) }); await done('Disconnected'); }, 'ghost')),
      el('div', { class: 'card' }, el('h3', {}, 'R2 only: the bucket needs this CORS policy'), el('pre', {}, JSON.stringify([{ AllowedOrigins: [location.origin], AllowedMethods: ['PUT', 'GET'], AllowedHeaders: ['Content-Type', 'Range'], MaxAgeSeconds: 3600 }], null, 2))));
  },

  async audit() {
    const { entries } = await api('GET', '/api/admin/audit');
    show('Audit log', table(['When', 'Actor', 'Admin', 'Action', 'Target', 'Old', 'New', 'Reason'],
      entries.map((a) => [when(a.createdAt), a.actor, a.admin ? `@${a.admin}` : '', a.action, `${a.targetType || ''} ${a.targetId ?? ''}`, code(a.oldValue), code(a.newValue), a.reason || ''])));
  },

  async backups() {
    const { backups } = await api('GET', '/api/admin/backups');
    show('Backups', el('p', { class: 'muted' }, 'The newest 30 are kept in data/backups/. “Full” includes every video and avatar. To restore: stop the server, replace data/app.db with a backup .db file, delete app.db-wal and app.db-shm, and start again.'),
      btn('Create backup now', async () => { await api('POST', '/api/admin/backups', {}); await done('Backup created'); }),
      table(['Backup', 'Database size', 'Download'], backups.map((b) => [b.name, `${Math.ceil(b.size / 1024)} KB`,
        el('div', { class: 'row' }, el('a', { href: `/api/admin/backups/${b.name}?type=db`, download: '' }, 'Database'), el('a', { href: `/api/admin/backups/${b.name}?type=full`, download: '' }, 'Full (.tar)'))])));
  },
};

async function render() {
  const [name, id] = (location.hash.slice(1) || 'overview').split('/');
  const tab = TABS.includes(name) ? name : 'overview';
  document.getElementById('tabs').replaceChildren(...TABS.map((t) => el('a', { href: `#${t}`, class: t === tab ? 'on' : '' }, t)));
  try {
    await views[tab](id);
  } catch (err) {
    show('That did not work', el('p', {}, err.message));
  }
}
addEventListener('hashchange', render);
render();
