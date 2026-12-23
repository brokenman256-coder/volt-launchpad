// Sends mail through the owner's Gmail account (SMTP over TLS, app password). No dependencies.
// Settings live in data/mail.json on this computer and are never sent to a browser.
import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import path from 'node:path';
import { DATA, PORT } from './config.js';
import { fail } from './util.js';

const FILE = path.join(DATA, 'mail.json');
// Tests only: a plain-text mail server on this same computer.
const TEST_PORT = Number(process.env.VELT_SMTP_TEST_PORT || 0);

export function mailConfig() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return null; }
}
/** Starting Velt with VELT_NO_MAIL=1 switches email approval off, in case Gmail stops working. */
export const mailOn = () => !process.env.VELT_NO_MAIL && !!mailConfig();
export const siteUrl = () => mailConfig()?.siteUrl || `http://localhost:${PORT}`;
export const saveMail = (config) => fs.writeFileSync(FILE, JSON.stringify(config), { mode: 0o600 });
export const removeMail = () => fs.rmSync(FILE, { force: true });

/** Gmail only. Dots and +tags are the same inbox, so they are removed. */
export function gmail(value) {
  const m = /^([a-z0-9.]{1,64})(\+[a-z0-9._-]{0,40})?@(gmail|googlemail)\.com$/.exec(String(value ?? '').trim().toLowerCase());
  const local = m?.[1].replaceAll('.', '');
  if (!local) fail(400, 'Enter a Gmail address (name@gmail.com)');
  return `${local}@gmail.com`;
}

export async function sendMail(to, subject, body, config = mailConfig()) {
  const socket = TEST_PORT ? net.connect(TEST_PORT, '127.0.0.1') : tls.connect({ host: 'smtp.gmail.com', port: 465, servername: 'smtp.gmail.com' });
  socket.setTimeout(15_000, () => socket.destroy(new Error('the mail server did not answer')));
  let buffer = '', waiting = null, broken = null;
  const settle = () => {
    if (!waiting) return;
    const end = /^(\d{3}) .*\r\n/m.exec(buffer);
    if (end) { buffer = buffer.slice(end.index + end[0].length); waiting.ok(Number(end[1])); waiting = null; } else if (broken) { waiting.no(broken); waiting = null; }
  };
  socket.on('data', (d) => { buffer += d; settle(); });
  socket.on('error', (err) => { broken = err; settle(); });
  socket.on('close', () => { broken ||= new Error('the mail server closed the connection'); settle(); });
  const say = async (line, expect) => {
    if (line !== null) socket.write(`${line}\r\n`);
    const code = await new Promise((ok, no) => { waiting = { ok, no }; settle(); });
    if (code !== expect) throw new Error(code === 535 ? 'Gmail refused the address or app password' : `the mail server answered ${code}`);
  };
  try {
    await say(null, 220);
    await say('EHLO velt.local', 250);
    await say(`AUTH PLAIN ${Buffer.from(`\0${config.address}\0${config.appPassword}`).toString('base64')}`, 235);
    await say(`MAIL FROM:<${config.address}>`, 250);
    await say(`RCPT TO:<${to}>`, 250);
    await say('DATA', 354);
    const data = [`From: Velt <${config.address}>`, `To: <${to}>`, `Subject: ${subject.replace(/[^\x20-\x7e]/g, '')}`, `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
      ...Buffer.from(body).toString('base64').match(/.{1,76}/g)].join('\r\n');
    await say(`${data}\r\n.`, 250);
    socket.write('QUIT\r\n');
  } finally {
    socket.end();
  }
}
