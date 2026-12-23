// Sign-up and login approved from the person's own Gmail with Yes or No, instead of a typed code.
// The browser that asked gets the session; the email link only answers the question.
import crypto from 'node:crypto';
import { route } from '../http.js';
import { get, run, now, tx } from '../db.js';
import { fail, text, username, userByName, userById } from '../util.js';
import { verifyPassword, startSession, clientIp } from '../auth.js';
import { rateLimit, checkSignup } from '../security.js';
import { notify, audit } from '../notify.js';
import { setting } from '../settings.js';
import { gmail, sendMail, mailOn, mailConfig, saveMail, removeMail, siteUrl } from '../mail.js';

const sha = (v) => crypto.createHash('sha256').update(String(v ?? '')).digest('hex');
const random = () => crypto.randomBytes(32).toString('base64url');
const LIFE = 10 * 60_000;
const WHAT = { signup: 'create a Velt account', login: 'log in to Velt', link: 'add this Gmail to a Velt account' };
export const userByEmail = (value) => get('SELECT * FROM users WHERE email=? AND deleted_at IS NULL', value);

/** Emails the question and returns the key the waiting browser polls with. */
export async function askByEmail(req, { kind, email, userId = null, name, data = null }) {
  rateLimit('mail', email, 600_000);
  const token = random(), poll = random();
  const ip = clientIp(req);
  const agent = String(req.headers['user-agent'] || 'unknown device').slice(0, 160);
  run('DELETE FROM email_requests WHERE expires_at<?', now());
  const id = run('INSERT INTO email_requests(token_hash,poll_hash,kind,user_id,data,ip,agent,expires_at) VALUES(?,?,?,?,?,?,?,?)',
    sha(token), sha(poll), kind, userId, JSON.stringify({ ...data, name, email }), ip, agent, now() + LIFE).lastInsertRowid;
  const link = `${siteUrl()}/#/confirm/${token}`;
  try {
    await sendMail(email, `Velt: is this you? Yes or No`,
      `Someone is trying to ${WHAT[kind]}.\n\nAccount: @${name}\nDevice: ${agent}\nNetwork address: ${ip}\n\nYES, it is me:\n${link}/yes\n\nNO, it is not me:\n${link}/no\n\nThe links work for 10 minutes. Nothing happens unless you answer Yes.\n`);
  } catch (err) {
    run('DELETE FROM email_requests WHERE id=?', id);
    console.error('Mail failed:', err.message);
    fail(503, 'The email could not be sent. Try again in a few minutes.');
  }
  return { waiting: poll };
}

const open = (column, value) => get(`SELECT * FROM email_requests WHERE ${column}=? AND expires_at>?`, sha(value), now()) || fail(410, 'This request has expired. Start again.');

route('POST', '/api/approval/info', {}, ({ body }) => {
  const r = open('token_hash', body.token);
  return { what: WHAT[r.kind], username: JSON.parse(r.data).name, ip: r.ip, device: r.agent, answered: r.status !== 'waiting' };
});

route('POST', '/api/approval/answer', {}, ({ req, body }) => {
  rateLimit('login', clientIp(req), 60_000);
  const r = open('token_hash', body.token);
  if (r.status !== 'waiting') fail(409, 'This request was already answered');
  const yes = body.answer === 'yes';
  const data = JSON.parse(r.data);
  let userId = r.user_id;
  tx(() => {
    if (yes && r.kind === 'signup') {
      if (userByName(data.name) || userByEmail(data.email)) fail(409, 'That username or Gmail was taken in the meantime. Sign up again.');
      userId = Number(run('INSERT INTO users(username,display_name,pass_hash,role,created_at,signup_ip,email) VALUES(?,?,?,?,?,?,?)',
        data.name, data.display, data.hash, 'user', now(), r.ip, data.email).lastInsertRowid);
    }
    if (yes && r.kind === 'link') {
      if (userByEmail(data.email)) fail(409, 'That Gmail belongs to another account');
      run('UPDATE users SET email=? WHERE id=?', data.email, userId);
    }
    run('UPDATE email_requests SET status=?, user_id=? WHERE id=?', yes ? 'yes' : 'no', userId, r.id);
  });
  if (yes && r.kind === 'signup') checkSignup(userId, r.ip);
  if (!yes && r.kind === 'login') notify(userId, 'security', `You refused a login from ${r.ip}. Change your password now.`, { link: '#/security' });
  return { ok: true, yes };
});

route('POST', '/api/approval/wait', {}, ({ req, res, body }) => {
  const r = open('poll_hash', body.key);
  if (r.status === 'waiting') return { status: 'waiting' };
  run('DELETE FROM email_requests WHERE id=?', r.id);
  if (r.status !== 'yes') return { status: 'no' };
  if (r.kind !== 'link') startSession(req, res, r.user_id, !!userById(r.user_id).banned_at);
  return { status: 'yes' };
});

route('POST', '/api/email', { auth: 'user' }, async ({ req, user, body }) => {
  if (!mailOn()) fail(409, 'Email is not set up on this site');
  if (!(await verifyPassword(body.password, user.pass_hash))) fail(403, 'Wrong password');
  const email = gmail(body.email);
  if (userByEmail(email)) fail(409, 'That Gmail belongs to an account already');
  return askByEmail(req, { kind: 'link', email, userId: user.id, name: user.username });
});

/* ---------- admin: the Gmail that sends the questions ---------- */
const view = () => ({ on: mailOn(), address: mailConfig()?.address || '', siteUrl: siteUrl() });
route('GET', '/api/admin/mail', { auth: 'admin' }, view);
route('PUT', '/api/admin/mail', { auth: 'admin' }, async ({ user, body }) => {
  if (body.remove) {
    removeMail();
    audit({ adminId: user.id, action: 'mail_disconnected', targetType: 'site' });
    return view();
  }
  const address = gmail(body.address);
  const appPassword = text(String(body.appPassword ?? '').replace(/\s/g, '') || mailConfig()?.appPassword, { name: 'App password', min: 16, max: 16 });
  const link = text(body.siteUrl, { name: 'Site address', min: 8, max: 200 }).replace(/\/+$/, '');
  if (!/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(link)) fail(400, 'Site address looks like https://velt.example.com');
  const config = { address, appPassword, siteUrl: link };
  // Saved only after a real mail goes out, so a typing mistake cannot lock anyone out.
  try {
    await sendMail(address, `${setting('site_name')}: email sign-in is on`, `Velt can send mail from this address.\nLinks will point to ${link}\n`, config);
  } catch (err) {
    fail(400, `Test mail failed: ${err.message}`);
  }
  saveMail(config);
  audit({ adminId: user.id, action: 'mail_connected', targetType: 'site', newValue: { address, siteUrl: link } });
  return view();
});
