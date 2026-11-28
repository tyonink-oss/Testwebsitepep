// End-to-end checks for the optional customer accounts: `node --disable-warning=ExperimentalWarning tests/accounts.mjs`.
// Starts the server on a free port with its own data directory, plays several customers over HTTP and uses
// the application's own modules for the laboratory's side (orders, certificates) and to read the mail outbox.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = await new Promise((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(path.join(tmpdir(), 'lab-accounts-'));
const ENV = {
  ...process.env, PORT: String(PORT), DATA_DIR: DATA, BASE_URL: BASE, NODE_ENV: 'test', DOMAIN: '',
  ADMIN_EMAIL: 'admin@example.test', ADMIN_PASSWORD: 'test-password-123', SEED_PLACEHOLDER_WALLETS: 'true',
  SMTP_HOST: '',                                   // no mail server: every message stays readable in the outbox table
};

let passed = 0, failed = 0;
const results = [];
function check(name, cond, detail = '') {
  if (cond) { passed++; results.push(`  ok    ${name}`); } else { failed++; results.push(`  FAIL  ${name}${detail ? '  ->  ' + detail : ''}`); }
}

// ---- helpers ------------------------------------------------------------------------------
let nextIp = 10;
class Jar {                                        // one visitor: a cookie jar and an address of its own
  constructor() { this.cookies = new Map(); this.ip = `10.1.0.${nextIp++}`; }
  header() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) { for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.cookies.set(kv.slice(0, i), kv.slice(i + 1)); } }
  async get(url) { const res = await fetch(BASE + url, { headers: { cookie: this.header(), 'x-forwarded-for': this.ip }, redirect: 'manual' }); this.store(res); return res; }
  async post(url, form = {}, origin = BASE) {
    const body = new URLSearchParams(form);
    const res = await fetch(BASE + url, { method: 'POST', headers: { cookie: this.header(), 'content-type': 'application/x-www-form-urlencoded', origin, 'x-forwarded-for': this.ip }, body, redirect: 'manual' });
    this.store(res); return res;
  }
  async text(url) { return (await this.get(url)).text(); }
}
const loc = (res) => res.headers.get('location') || '';
// Runs a snippet inside the app's own modules, against the test data directory.
function lab(code) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', `(async () => { ${code} })().catch((e) => { console.error(e); process.exit(1); });`], { cwd: ROOT, env: ENV });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.on('close', (status) => (status === 0 ? resolve(out.trim()) : reject(new Error('lab step failed: ' + err))));
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (s) => JSON.stringify(String(s));
const userRow = async (email) => JSON.parse(await lab(`const { get } = require('./src/db'); console.log(JSON.stringify(get('SELECT * FROM users WHERE email = ?', ${q(email)}) || null));`));
const mails = async (to, kind) => JSON.parse(await lab(`const { all } = require('./src/db'); console.log(JSON.stringify(all('SELECT kind, to_addr, subject, body_text, html FROM emails WHERE to_addr = ? AND kind = ? ORDER BY id', ${q(to)}, ${q(kind)})));`));
async function lastMail(to, kind) {
  for (let i = 0; i < 10; i++) { const list = await mails(to, kind); if (list.length) return list[list.length - 1]; await sleep(150); }
  return null;
}
const tokenIn = (mail, route) => ((mail ? mail.body_text : '').match(new RegExp(`/${route}/([A-Za-z0-9_-]+)`)) || [])[1] || '';
// A guest order (no account), placed through the same module the checkout uses.
const newOrder = (email = '', slug = 'retatrutide') => lab(`const { get } = require('./src/db'); const o = require('./src/orders');
  const test = get('SELECT * FROM tests WHERE slug = ?', ${q(slug)});
  const order = o.createOrder({ email: ${q(email)}, notes: '', subtotal: test.price_cents, pay: { method: 'crypto', asset: 'USDT', amount: (test.price_cents / 100 - Math.random()).toFixed(2), address: 'T-test', network: 'TRC-20' },
    lines: [{ test, addons: [], declared_amount: '10 mg', lot: '', manufacturer: '', line_cents: test.price_cents }] });
  console.log(order.order_no);`);
const orderOwner = async (no) => (await lab(`const { get } = require('./src/db'); const o = get('SELECT user_id FROM orders WHERE order_no = ?', ${q(no)}); console.log(o ? String(o.user_id) : 'missing');`));
// A code the server will accept now: inside the time window and newer than the last step that was used.
async function totp(email) {
  for (let i = 0; i < 40; i++) {
    const out = await lab(`const { get } = require('./src/db'); const util = require('./src/util'); const u = get('SELECT totp_secret, totp_last_step FROM users WHERE email = ?', ${q(email)});
      const now = Math.floor(Date.now() / 30000); const step = Math.max(now - 1, u.totp_last_step + 1); console.log(step <= now + 1 ? util.totpCode(u.totp_secret, step) : 'wait');`);
    if (out !== 'wait') return out;
    await sleep(2000);
  }
  throw new Error('no usable time step');
}
async function signIn(jar, email, password, extra = {}) { return jar.post('/signin', { email, password, ...extra }); }

// ---- start the app ------------------------------------------------------------------------
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: ROOT, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
server.stdout.on('data', (d) => { log += d; }); server.stderr.on('data', (d) => { log += d; });
for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch { /* not up yet */ } await sleep(250); }

const A = { email: 'anna@example.test', password: 'a long sentence works', name: 'Anna Berg' };
const B = { email: 'ben@example.test', password: 'another-long-password' };

try {
  // 1. pages and the closed door
  for (const u of ['/signin', '/signup', '/forgot']) check(`GET ${u} is 200`, (await fetch(BASE + u)).status === 200);
  let r = await fetch(BASE + '/account', { redirect: 'manual' });
  check('the account area redirects visitors to sign-in and remembers the page', r.status === 302 && loc(r) === '/signin?next=%2Faccount', `${r.status} ${loc(r)}`);
  r = await fetch(BASE + '/account/security', { redirect: 'manual' });
  check('every account page is closed to visitors', r.status === 302 && loc(r).startsWith('/signin'));
  const signinPage = await (await fetch(BASE + '/signin')).text();
  check('sign-in page offers tracking by order ID with the field the track page reads', /<form[^>]+action="\/track"/.test(signinPage) && /name="id"/.test(signinPage));
  check('sign-in page has no inline script', !/<script(?![^>]*\bsrc=)/i.test(signinPage));

  // 2. sign up
  const a = new Jar();
  r = await a.post('/signup', { email: A.email, password: 'too short', name: A.name });
  check('sign-up rejects a password under 10 characters and states the rule', r.status === 422 && /at least 10 characters/i.test(await r.text()));
  r = await a.post('/signup', { email: 'not-an-email', password: A.password });
  check('sign-up rejects a malformed email address', r.status === 422);
  check('a rejected sign-up creates no account and no session', (await userRow(A.email)) === null && (await a.get('/account')).status === 302);
  r = await a.post('/signup', { email: `  ${A.email.toUpperCase()} `, password: A.password, name: A.name });
  check('sign-up signs the customer in and lands on /account', r.status === 303 && loc(r) === '/account', `${r.status} ${loc(r)}`);
  let page = await a.text('/account');
  check('the overview greets the customer and shows the address', page.includes('Anna') && page.includes(A.email));
  let ua = await userRow(A.email);
  check('the password is stored as a scrypt hash only', !!ua && ua.password_hash.startsWith('scrypt$') && !JSON.stringify(ua).includes(A.password));
  check('a new account starts with an unconfirmed address', ua.email_verified === 0);
  const verifyMail = await lastMail(A.email, 'account_verify');
  const verifyToken = tokenIn(verifyMail, 'account/confirm');
  check('sign-up sends a confirmation link', !!verifyToken && /Vialidated/.test(verifyMail.subject), verifyMail ? verifyMail.subject : 'no mail');
  check('the confirmation token is random, long and stored only as a hash', verifyToken.length >= 32 && ua.verify_token_hash === crypto.createHash('sha256').update(verifyToken).digest('hex') && !JSON.stringify(ua).includes(verifyToken));
  check('account emails carry no tracking and no remote images', !!verifyMail && !/<img|utm_|open\.gif|pixel/i.test(verifyMail.html) && verifyMail.body_text.includes(`${BASE}/account/confirm/`));
  r = await a.get('/signin');
  check('a signed-in customer who opens /signin is sent to /account', r.status === 302 && loc(r) === '/account');
  r = await a.get('/signup');
  check('a signed-in customer who opens /signup is sent to /account', r.status === 302 && loc(r) === '/account');
  check('account pages are not cached', ((await a.get('/account')).headers.get('cache-control') || '').includes('no-store'));

  // a second sign-up with the same address
  const stranger = new Jar();
  r = await stranger.post('/signup', { email: A.email, password: 'some other password' });
  const dupBody = await r.text();
  check('signing up with a registered address gives a neutral answer and no session', r.status === 422 && !/already (registered|exists|in use)/i.test(dupBody) && (await stranger.get('/account')).status === 302);
  check('the registered account is untouched by the second sign-up', (await userRow(A.email)).password_hash === ua.password_hash);

  // 3. sign out
  r = await a.get('/signout');
  check('a GET never signs anybody out', (await a.get('/account')).status === 200);
  r = await a.post('/signout');
  check('sign out is a POST and ends the session', r.status === 303 && loc(r) === '/signin' && (await a.get('/account')).status === 302);

  // 4. sign in
  r = await signIn(a, A.email, 'wrong password here');
  const wrongBody = await r.text();
  check('a wrong password is refused', r.status === 401 && (await a.get('/account')).status === 302);
  r = await signIn(a, 'nobody@example.test', 'wrong password here');
  const unknownBody = await r.text();
  const said = (html) => (html.match(/role="alert">([\s\S]*?)<\/div>/) || [])[1];
  check('unknown address and wrong password get the same message', r.status === 401 && !!said(wrongBody) && said(wrongBody) === said(unknownBody), `${said(wrongBody)} / ${said(unknownBody)}`);
  r = await signIn(a, A.email, A.password, { next: '/account/orders' });
  check('sign-in returns to a local next path', r.status === 303 && loc(r) === '/account/orders', `${r.status} ${loc(r)}`);
  for (const evil of ['https://evil.example/', '//evil.example', '/\\evil.example', '/signout']) {
    const j = new Jar();
    r = await signIn(j, A.email, A.password, { next: evil });
    check(`sign-in ignores the next address ${evil}`, r.status === 303 && loc(r) === '/account', loc(r));
  }
  r = await fetch(BASE + '/signin?next=' + encodeURIComponent('https://evil.example/'));
  check('a foreign next address never reaches the form', !(await r.text()).includes('evil.example'));
  r = await new Jar().post('/signin', { email: A.email, password: A.password }, 'https://evil.example');
  check('cross-site sign-in posts are rejected', r.status === 403);

  // 5. rate limit per connection
  const noisy = new Jar();
  const codes = [];
  for (let i = 0; i < 9; i++) codes.push((await signIn(noisy, `guess${i}@example.test`, 'wrong password here')).status);
  check('sign-in is limited per connection: 8 failures, then 429', codes.slice(0, 8).every((c) => c === 401) && codes[8] === 429, codes.join(','));
  r = await signIn(noisy, A.email, A.password);
  check('a blocked connection is refused even with the right password', r.status === 429 && (await noisy.get('/account')).status === 302);
  check('other connections are not affected by the block', (await signIn(new Jar(), A.email, A.password)).status === 303);
  const spammer = new Jar();
  const ups = [];
  for (let i = 0; i < 7; i++) { const j = new Jar(); j.ip = spammer.ip; ups.push((await j.post('/signup', { email: `bulk${i}@example.test`, password: 'a password long enough' })).status); }
  check('sign-up is limited per connection', ups.slice(0, 6).every((c) => c === 303) && ups[6] === 429, ups.join(','));
  const resetter = new Jar();
  const fg = [];
  for (let i = 0; i < 6; i++) fg.push((await resetter.post('/forgot', { email: `reset${i}@example.test` })).status);
  check('reset requests are limited per connection', fg.slice(0, 5).every((c) => c === 200) && fg[5] === 429, fg.join(','));

  // 6. attach an order by its ID
  const order1 = await newOrder();
  r = await a.post('/account/orders/attach', { order: 'nonsense' });
  check('attaching rejects a malformed order ID', r.status === 422);
  r = await a.post('/account/orders/attach', { order: 'ORD-ZZZZZ' });
  check('attaching an unknown order ID is 404', r.status === 404);
  r = await a.post('/account/orders/attach', { order: order1.toLowerCase().replace('-', ' ') });
  check('an order joins the account by its ID', r.status === 303 && (await orderOwner(order1)) === String(ua.id), `${r.status} owner ${await orderOwner(order1)}`);
  page = await a.text('/account/orders');
  check('the orders page lists the order and links to it', page.includes(order1) && page.includes(`href="/order/${order1}"`));
  check('the overview shows it as an active order waiting for payment', /Step 1 of 7/.test(await a.text('/account')) && (await a.text('/account')).includes(`${order1} is waiting for payment`));

  // sign-up with ?order=
  const order2 = await newOrder('', 'tirzepatide');
  const b = new Jar();
  check('the sign-up page announces the order it will add', (await b.text(`/signup?order=${order2}`)).includes(order2));
  r = await b.post('/signup', { email: B.email, password: B.password, order: order2 });
  const ub = await userRow(B.email);
  check('sign-up with ?order= attaches that order', r.status === 303 && (await orderOwner(order2)) === String(ub.id));

  // sign-in with ?order=, and the same link for somebody who is already signed in
  const order3 = await newOrder('', 'bpc-157');
  r = await b.get(`/signin?order=${order3}&next=/account/reports`);
  check('a signed-in customer following an ?order= link gets the prefilled form, nothing is attached by a GET', r.status === 302 && loc(r) === `/account/orders?order=${order3}` && (await b.text(loc(r))).includes(`value="${order3}"`) && (await orderOwner(order3)) === 'null', `${r.status} ${loc(r)}`);
  await b.post('/signout');
  r = await signIn(b, B.email, B.password, { order: order3 });
  check('sign-in with ?order= attaches that order', r.status === 303 && (await orderOwner(order3)) === String(ub.id));

  // 7. isolation between two customers
  const certA = await lab(`const o = require('./src/orders'); const c = require('./src/certs'); const { get } = require('./src/db');
    const order = get('SELECT * FROM orders WHERE order_no = ?', ${q(order1)});
    for (const s of ['paid', 'in_transit', 'received', 'in_analysis']) await o.setStatus(order.id, s, { actor: 'test', notify: false });
    const id = c.issueCertificate({ sampleId: o.samplesOf(order.id)[0].id, input: { hplc_purity_pct: 98.42, content_mg: 9.71, ms_observed: 4731.4, peaks: [{ rt: 7.9, area_pct: 98.42, name: 'Retatrutide' }] } });
    await o.syncCertificateStatus(order.id, 'test'); console.log(id);`);
  page = await a.text('/account/reports');
  check('the customer sees the report of their order with its headline value', page.includes(certA) && page.includes(`href="/verify/${certA}"`) && page.includes('98.42'), certA);
  page = await a.text('/account');
  check('the overview counts the report and computes the turnaround from the customer\'s own order', page.includes(certA) && /Signed reports/.test(page) && /Your average turnaround/.test(page));
  check('a customer without a finished order sees no turnaround figure', !/Your average turnaround/.test(await b.text('/account')));
  let leak = '';
  for (const u of ['/account', '/account/orders', '/account/reports', '/account/details', '/account/security']) {
    const html = await b.text(u);
    if (html.includes(order1) || html.includes(certA) || html.includes(A.email)) leak += ` ${u}`;
  }
  check('another customer sees none of these orders, reports or details', leak === '', leak);
  page = await a.text('/account/orders');
  check('and the other way round', !page.includes(order2) && !page.includes(order3) && !page.includes(B.email));
  r = await b.post('/account/orders/attach', { order: order1 });
  check('an order that belongs to an account cannot be taken over with its ID', r.status === 422 && (await orderOwner(order1)) === String(ua.id));
  r = await new Jar().post('/account/orders/attach', { order: order2 });
  check('attaching needs a session', r.status === 302 && loc(r).startsWith('/signin') && (await orderOwner(order2)) === String(ub.id));

  // 8. email confirmation and guest orders with the same address
  const guestOrder = await newOrder(A.email, 'semaglutide');
  await a.get('/account/orders');
  check('a guest order with the same address is NOT attached while the address is unconfirmed', (await orderOwner(guestOrder)) === 'null');
  r = await fetch(`${BASE}/account/confirm/${verifyToken}`);
  check('opening the confirmation link shows a page and changes nothing yet', r.status === 200 && (await userRow(A.email)).email_verified === 0);
  r = await new Jar().post(`/account/confirm/${verifyToken}`);
  check('confirming the address works without being signed in', r.status === 303 && (await userRow(A.email)).email_verified === 1);
  check('the guest order joins the account once the address is confirmed', (await orderOwner(guestOrder)) === String(ua.id));
  check('a confirmation link works once', (await new Jar().post(`/account/confirm/${verifyToken}`)).status === 404);
  const laterGuest = await newOrder(A.email, 'bpc-157');
  await a.get('/account');
  check('later guest orders with the confirmed address join on the next visit', (await orderOwner(laterGuest)) === String(ua.id));
  const strangerOrder = await newOrder('victim@example.test');
  const thief = new Jar();
  await thief.post('/signup', { email: 'victim@example.test', password: 'registered by someone else' });
  await thief.get('/account/orders');
  check('registering a stranger\'s address does not hand over their orders', (await orderOwner(strangerOrder)) === 'null' && !(await thief.text('/account/orders')).includes(strangerOrder));

  // 9. forgot / reset
  const f = new Jar();
  r = await f.post('/forgot', { email: 'nobody@example.test' });
  const unknownAnswer = (await r.text()).replace(/nobody@example\.test/g, 'X');
  r = await f.post('/forgot', { email: A.email });
  const knownAnswer = (await r.text()).replace(new RegExp(A.email.replace(/\./g, '\\.'), 'g'), 'X');
  check('the reset request answers the same for known and unknown addresses', r.status === 200 && knownAnswer === unknownAnswer && /If an account exists/.test(knownAnswer));
  check('no reset mail goes to an address without an account', (await mails('nobody@example.test', 'account_reset')).length === 0);
  const resetMail = await lastMail(A.email, 'account_reset');
  const resetToken = tokenIn(resetMail, 'reset');
  ua = await userRow(A.email);
  check('the reset link is mailed and only its hash is stored', resetToken.length >= 32 && ua.reset_token_hash === crypto.createHash('sha256').update(resetToken).digest('hex'));
  check('the reset link expires within the hour', new Date(ua.reset_expires).getTime() - Date.now() <= 60 * 60 * 1000 && new Date(ua.reset_expires).getTime() > Date.now());
  check('an unknown reset token is 404', (await fetch(`${BASE}/reset/${'x'.repeat(43)}`)).status === 404);
  check('the reset page opens with the token', (await fetch(`${BASE}/reset/${resetToken}`)).status === 200);
  r = await f.post(`/reset/${resetToken}`, { password: 'short' });
  check('reset enforces the password rule', r.status === 422 && (await userRow(A.email)).password_hash === ua.password_hash);
  const NEW = 'a brand new long password';
  r = await f.post(`/reset/${resetToken}`, { password: NEW });
  check('reset sets the new password', r.status === 303 && loc(r) === '/signin');
  check('the session from before the reset is signed out', (await a.get('/account')).status === 302);
  check('the reset link works once', (await fetch(`${BASE}/reset/${resetToken}`)).status === 404 && (await f.post(`/reset/${resetToken}`, { password: 'yet another long one' })).status === 404);
  check('the old password no longer works', (await signIn(new Jar(), A.email, A.password)).status === 401);
  A.password = NEW;
  check('the new password works', (await signIn(a, A.email, A.password)).status === 303 && (await a.get('/account')).status === 200);
  check('a notice about the changed password is mailed', !!(await lastMail(A.email, 'account_password_changed')));
  await f.post('/forgot', { email: B.email });
  const expToken = tokenIn(await lastMail(B.email, 'account_reset'), 'reset');
  await lab(`require('./src/db').run("UPDATE users SET reset_expires = ? WHERE email = ?", new Date(Date.now() - 1000).toISOString(), ${q(B.email)});`);
  check('an expired reset link is refused', !!expToken && (await fetch(`${BASE}/reset/${expToken}`)).status === 404 && (await f.post(`/reset/${expToken}`, { password: 'this should never be set' })).status === 404);

  // 10. two-factor sign-in
  r = await a.post('/account/security/2fa/start', { current_password: 'not the password' });
  check('two-factor setup needs the current password', r.status === 422 && (await userRow(A.email)).totp_secret === '');
  r = await a.post('/account/security/2fa/start', { current_password: A.password });
  ua = await userRow(A.email);
  check('setup creates a secret but does not switch two-factor on yet', r.status === 303 && ua.totp_secret.length >= 32 && ua.totp_enabled === 0);
  page = await a.text('/account/security');
  check('the setup page shows the key and a QR code', page.includes(ua.totp_secret.slice(0, 4)) && /<svg[^>]+aria-label="QR code"/.test(page));
  r = await a.post('/account/security/2fa/confirm', { code: '000000' });
  check('a wrong code does not switch it on', r.status === 422 && (await userRow(A.email)).totp_enabled === 0);
  r = await a.post('/account/security/2fa/confirm', { code: await totp(A.email) });
  page = await r.text();
  const recovery = [...page.matchAll(/<li>([2-9A-Z]{5}-[2-9A-Z]{5})<\/li>/g)].map((m) => m[1]);
  ua = await userRow(A.email);
  check('the right code switches two-factor on and shows recovery codes once', r.status === 200 && ua.totp_enabled === 1 && recovery.length === 8, `${r.status} ${recovery.length}`);
  check('recovery codes are stored as hashes only', !recovery.some((c) => ua.recovery_codes.includes(c.replace('-', ''))) && !(await a.text('/account/security')).includes(recovery[0]));
  await a.post('/signout');
  r = await signIn(a, A.email, A.password, { next: '/account/reports' });
  check('with two-factor on, the password alone leads to the code step', r.status === 303 && loc(r) === '/signin/code');
  check('and gives no access yet', (await a.get('/account')).status === 302 && (await a.get('/signin/code')).status === 200);
  r = await a.post('/signin/code', { code: '123456' });
  check('a wrong code is refused', r.status === 401 && (await a.get('/account')).status === 302);
  const good = await totp(A.email);
  r = await a.post('/signin/code', { code: good });
  check('the right code completes the sign-in and returns to the requested page', r.status === 303 && loc(r) === '/account/reports' && (await a.get('/account')).status === 200, `${r.status} ${loc(r)}`);
  await a.post('/signout');
  await signIn(a, A.email, A.password);
  r = await a.post('/signin/code', { code: good });
  check('a code cannot be used twice', r.status === 401);
  r = await a.post('/signin/code', { code: '', recovery: recovery[0].toLowerCase() });
  check('a recovery code replaces the app code', r.status === 303 && (await a.get('/account')).status === 200);
  await a.post('/signout');
  await signIn(a, A.email, A.password);
  r = await a.post('/signin/code', { recovery: recovery[0] });
  check('a recovery code works once', r.status === 401);
  check('the code step cannot be reached without the password', (await new Jar().get('/signin/code')).status === 302 && (await new Jar().post('/signin/code', { code: good })).status === 303);
  r = await a.post('/signin/code', { recovery: recovery[1] });
  r = await a.post('/account/security/2fa/disable', { current_password: 'not the password' });
  check('switching two-factor off needs the current password', r.status === 422 && (await userRow(A.email)).totp_enabled === 1);
  r = await a.post('/account/security/2fa/disable', { current_password: A.password });
  ua = await userRow(A.email);
  check('two-factor can be switched off', r.status === 303 && ua.totp_enabled === 0 && ua.totp_secret === '' && ua.recovery_codes === '[]');

  // 11. details: name and email address
  r = await a.post('/account/details', { name: '  Anna   <b>Berg</b> ' });
  page = await a.text('/account/details');
  check('the name can be changed and is escaped', r.status === 303 && !page.includes('<b>Berg</b>') && (await userRow(A.email)).name.startsWith('Anna'));
  const NEWMAIL = 'anna.new@example.test';
  r = await a.post('/account/details/email', { email: NEWMAIL, current_password: 'not the password' });
  check('changing the address needs the current password', r.status === 422 && (await userRow(A.email)).pending_email === '');
  r = await a.post('/account/details/email', { email: NEWMAIL, current_password: A.password });
  ua = await userRow(A.email);
  check('a new address waits for confirmation; the account keeps the old one', r.status === 303 && !!ua && ua.pending_email === NEWMAIL && (await userRow(NEWMAIL)) === null);
  const changeToken = tokenIn(await lastMail(NEWMAIL, 'account_verify'), 'account/confirm');
  check('the link goes to the new address and a notice to the old one', !!changeToken && !!(await lastMail(A.email, 'account_email_change')));
  r = await a.post(`/account/confirm/${changeToken}`);
  check('confirming switches the account to the new address', r.status === 303 && (await userRow(A.email)) === null && (await userRow(NEWMAIL)).email_verified === 1);
  A.email = NEWMAIL;
  check('sign-in works with the new address', (await signIn(new Jar(), A.email, A.password)).status === 303);
  r = await a.post('/account/details/email', { email: B.email, current_password: A.password });
  check('asking for an address of another account answers the same and sends that address nothing', r.status === 303 && (await mails(B.email, 'account_verify')).length === 1);
  await a.post('/account/details/email/cancel');
  check('a pending change can be cancelled', (await userRow(A.email)).pending_email === '');

  // 12. change password
  const other = new Jar();
  await signIn(other, A.email, A.password);
  r = await a.post('/account/security/password', { current_password: 'not the password', password: 'whatever long password' });
  check('changing the password needs the current one', r.status === 422);
  r = await a.post('/account/security/password', { current_password: A.password, password: 'short' });
  check('changing the password enforces the rule', r.status === 422);
  r = await a.post('/account/security/password', { current_password: A.password, password: 'the third long password' });
  A.password = 'the third long password';
  check('the password can be changed and this session continues', r.status === 303 && (await a.get('/account')).status === 200);
  check('sessions on other devices end with the old password', (await other.get('/account')).status === 302);

  // 13. no dead links on the account pages
  const seen = new Set();
  for (const u of ['/account', '/account/orders', '/account/reports', '/account/details', '/account/security']) {
    const html = await a.text(u);
    for (const m of html.slice(html.indexOf('<main'), html.indexOf('</main>')).matchAll(/href="(\/[^"#]*)/g)) seen.add(m[1]);
  }
  for (const u of ['/signin', '/signup', '/forgot']) {
    const html = await (await fetch(BASE + u)).text();
    for (const m of html.slice(html.indexOf('<main'), html.indexOf('</main>')).matchAll(/href="(\/[^"#]*)/g)) seen.add(m[1]);
  }
  const dead = [];
  for (const u of seen) { const res = await a.get(u); if (res.status >= 400) dead.push(`${u} (${res.status})`); }
  check(`no dead links on the account pages (${seen.size} checked)`, seen.size > 8 && dead.length === 0, dead.join(', '));

  // 14. delete the account
  r = await a.post('/account/delete', { current_password: 'not the password', confirm: '1' });
  check('deleting needs the password', r.status === 422 && !!(await userRow(A.email)));
  r = await a.post('/account/delete', { current_password: A.password });
  check('deleting needs the confirmation', r.status === 422 && !!(await userRow(A.email)));
  r = await a.post('/account/delete', { current_password: A.password, confirm: '1' });
  check('the account is deleted', r.status === 303 && loc(r) === '/' && (await userRow(A.email)) === null);
  check('its orders are detached, not deleted', (await orderOwner(order1)) === 'null' && (await orderOwner(guestOrder)) === 'null');
  r = await fetch(`${BASE}/order/${order1}/status.json`);
  check('the orders stay reachable with their order ID', r.status === 200 && (await r.json()).status === 'certificate_issued');
  check('the report stays verifiable', (await fetch(`${BASE}/verify/${certA}.json`)).status === 200);
  check('the session ends with the account', (await a.get('/account')).status === 302 && (await signIn(new Jar(), A.email, A.password)).status === 401);
  check('other accounts are untouched', (await signIn(new Jar(), B.email, B.password)).status === 303 && (await orderOwner(order2)) === String(ub.id));
} catch (e) {
  failed++; results.push('  FAIL  test run aborted  ->  ' + (e.stack || e));
} finally {
  server.kill();
  await sleep(200);
  try { rmSync(DATA, { recursive: true, force: true }); } catch { /* temp dir is cleaned by the OS otherwise */ }
}

console.log(results.join('\n'));
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) console.log('\nServer log (tail):\n' + log.split('\n').slice(-25).join('\n'));
process.exit(failed ? 1 : 0);
