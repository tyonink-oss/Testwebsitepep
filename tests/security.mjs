// Security checks: `node --disable-warning=ExperimentalWarning tests/security.mjs`.
// Starts the server on a free port with its own data directory and checks over HTTP: server-side sessions,
// cross-site posts, rate limits on order and report look-ups, the one-time checkout token, admin sign-in limits,
// headers, robots.txt and the design mockups under /preview. Reads and adjusts the database directly where a
// check needs it (an expired session, two-factor secrets).
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const freePort = () => new Promise((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(path.join(tmpdir(), 'lab-security-'));
const ADMIN = { email: 'admin@example.test', password: 'test-password-123' };
const ENV = {
  ...process.env, PORT: String(PORT), DATA_DIR: DATA, BASE_URL: BASE, NODE_ENV: 'test', DOMAIN: '',
  ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password, SEED_PLACEHOLDER_WALLETS: 'true', SMTP_HOST: '',
};

let passed = 0, failed = 0;
const results = [];
function check(name, cond, detail = '') {
  if (cond) { passed++; results.push(`  ok    ${name}`); } else { failed++; results.push(`  FAIL  ${name}${detail ? '  ->  ' + detail : ''}`); }
}

// ---- helpers ------------------------------------------------------------------------------
let nextIp = 10;
const newIp = () => `10.7.${Math.floor(nextIp / 250)}.${(nextIp++ % 250) + 1}`;
class Jar {                                        // one visitor: a cookie jar and an address of its own
  constructor(ip = newIp()) { this.cookies = new Map(); this.ip = ip; this.lastSetCookie = []; }
  header() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) {
    this.lastSetCookie = res.headers.getSetCookie();
    for (const c of this.lastSetCookie) {
      const [kv] = c.split(';'); const i = kv.indexOf('='); const v = kv.slice(i + 1);
      if (/Max-Age=0/.test(c)) this.cookies.delete(kv.slice(0, i)); else this.cookies.set(kv.slice(0, i), v);
    }
  }
  get sid() { return this.cookies.get('lv_session') || ''; }
  async get(url, headers = {}) { const res = await fetch(BASE + url, { headers: { cookie: this.header(), 'x-forwarded-for': this.ip, ...headers }, redirect: 'manual' }); this.store(res); return res; }
  async post(url, form = {}, headers = { origin: BASE }) {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(form)) (Array.isArray(v) ? v : [v]).forEach((x) => body.append(k, x));
    const res = await fetch(BASE + url, { method: 'POST', headers: { cookie: this.header(), 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': this.ip, ...headers }, body, redirect: 'manual' });
    this.store(res); return res;
  }
  async text(url) { return (await this.get(url)).text(); }
}
const loc = (res) => res.headers.get('location') || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tally = (list) => list.reduce((m, s) => { m[s] = (m[s] || 0) + 1; return m; }, {});
const rnd = (n) => { const A = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; let s = ''; while (s.length < n) s += A[crypto.randomInt(A.length)]; return s; };
// A copy of a jar's cookie, replayed later from somewhere else.
const replay = (cookie, url) => fetch(BASE + url, { headers: { cookie, 'x-forwarded-for': newIp() }, redirect: 'manual' });
const csrfOf = (html) => (html.match(/name="_csrf" value="([^"]+)"/) || [])[1] || '';
// TOTP (RFC 6238, SHA-1, 6 digits, 30 s), written out here so the test does not load the app's modules.
function totpCode(secret, step) {
  let bits = 0, value = 0; const out = [];
  for (const ch of secret.toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    value = (value << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', Buffer.from(out)).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}
// A code the server accepts now: inside the window and later than the last step used.
async function freshCode(secret, lastStep) {
  for (let i = 0; i < 40; i++) {
    const now = Math.floor(Date.now() / 30000);
    const step = Math.max(now - 1, lastStep + 1);
    if (step <= now + 1) return totpCode(secret, step);
    await sleep(2000);
  }
  throw new Error('no usable time step');
}

// ---- start the app ------------------------------------------------------------------------
function startServer(env) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.log = '';
  child.stdout.on('data', (d) => { child.log += d; }); child.stderr.on('data', (d) => { child.log += d; });
  return child;
}
async function waitUp(base) { for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/healthz')).ok) return; } catch { /* not up yet */ } await sleep(250); } }
const server = startServer(ENV);
await waitUp(BASE);
const db = new DatabaseSync(path.join(DATA, 'lab.db'));
db.exec('PRAGMA busy_timeout = 5000');
const one = (sql, ...p) => db.prepare(sql).get(...p);
const sessionRows = () => one('SELECT COUNT(*) AS n FROM sessions').n;
const sessionKey = (cookie) => crypto.createHash('sha256').update(`session:${decodeURIComponent(cookie).split('.')[0]}`).digest('hex');
let second = null, third = null;

try {
  const testId = one("SELECT id FROM tests WHERE slug = 'bpc-157'").id;
  const exampleNo = one('SELECT order_no FROM orders WHERE is_demo = 1').order_no;
  check('the first-boot log names the example order', server.log.includes(`and the example order ${exampleNo}`), server.log.split('\n')[0]);

  // 1. cross-site posts (acc-01, sec-03): Origin "null", unreadable origins and Sec-Fetch-Site cross-site are refused
  const attacker = { email: 'attacker@example.test', password: 'attacker-password-1' };
  let r = await new Jar().post('/signup', attacker);
  check('sign-up from the site itself works', r.status === 303 && loc(r) === '/account', `${r.status} ${loc(r)}`);
  const variants = {
    'Origin: null (no-referrer page, sandboxed frame)': { origin: 'null' },
    'an Origin that is not a URL': { origin: 'not a url' },
    'an Origin that only starts like this site': { origin: `${BASE}.evil.example` },
    'another site': { origin: 'https://evil.example' },
    'Sec-Fetch-Site: cross-site without Origin': { 'sec-fetch-site': 'cross-site' },
    'Sec-Fetch-Site: cross-site with Origin null': { origin: 'null', 'sec-fetch-site': 'cross-site' },
    'a Referer from another site': { referer: 'https://evil.example/page' },
  };
  for (const [name, headers] of Object.entries(variants)) {
    const j = new Jar();
    r = await j.post('/signin', attacker, headers);
    check(`a sign-in post with ${name} is refused and starts no session`, r.status === 403 && !j.sid && (await j.get('/account')).status === 302, `${r.status} ${loc(r)}`);
  }
  for (const url of ['/signup', '/signout', '/cart/add', '/cart/remove', '/contact', '/checkout', `/order/${exampleNo}/public`]) {
    r = await new Jar().post(url, { test_id: testId, email: 'x@example.test', password: 'a long password 1' }, { origin: 'null' });
    check(`POST ${url} with Origin null is refused`, r.status === 403, String(r.status));
  }
  r = await new Jar().post('/signin', attacker, { origin: BASE, 'sec-fetch-site': 'same-origin' });
  check('a same-origin sign-in still works', r.status === 303 && loc(r) === '/account');
  r = await new Jar().post('/signin', attacker, { referer: `${BASE}/signin` });
  check('a post with only a same-site Referer still works', r.status === 303);
  r = await new Jar().post('/signin', attacker, {});
  check('a post with neither Origin nor Referer (a non-browser client) still works', r.status === 303);
  // a signed-in victim: a refused cross-site post changes nothing in the victim's session
  const victim = new Jar();
  await victim.post('/signup', { email: 'victim@example.test', password: 'victim-password-1' });
  await victim.post('/cart/add', { test_id: testId, lot: 'MINE' });
  const victimSid = victim.sid;
  r = await fetch(`${BASE}/cart/remove`, { method: 'POST', headers: { origin: 'null', 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': victim.ip }, body: 'index=0', redirect: 'manual' });
  check('a refused cross-site post sets no cookie', r.status === 403 && r.headers.getSetCookie().length === 0);
  check('the victim stays signed in with the cart intact', victim.sid === victimSid && (await victim.get('/account')).status === 200 && (await victim.text('/cart')).includes('MINE'));

  // 2. server-side sessions (acc-04, sec-04, admin-05, sec-05, guest-09)
  const g = new Jar();
  await g.post('/cart/add', { test_id: testId, lot: 'LOT-ONE' });
  const raw = decodeURIComponent(g.sid);
  check('the cookie carries only a signed random ID', /^[A-Za-z0-9_-]{32}\.[A-Za-z0-9_-]{43}$/.test(raw), raw);
  check('the cookie holds no session data', !Buffer.from(raw.split('.')[0], 'base64url').toString('latin1').includes('LOT-ONE'));
  const row = one('SELECT data, expires_at FROM sessions WHERE id = ?', sessionKey(g.sid));
  check('the data lives in the sessions table under a hash of the ID', !!row && row.data.includes('LOT-ONE') && !one('SELECT 1 AS x FROM sessions WHERE id = ?', raw.split('.')[0]));
  check('a session lasts 30 days from the last visit', !!row && Math.abs(row.expires_at - (Date.now() + 30 * 86400000)) < 60000);
  check('the cookie is HttpOnly and SameSite=Lax, without Secure on plain http', g.lastSetCookie.some((c) => /^lv_session=/.test(c) && /HttpOnly/.test(c) && /SameSite=Lax/.test(c) && !/Secure/.test(c)), g.lastSetCookie.join(' | '));
  const tampered = g.sid.replace(/^./, (c) => (c === 'A' ? 'B' : 'A'));
  r = await fetch(`${BASE}/cart`, { headers: { cookie: `lv_session=${tampered}` } });
  check('a tampered session cookie is ignored and cleared', !(await r.text()).includes('LOT-ONE') && r.headers.getSetCookie().some((c) => /^lv_session=;/.test(c) && /Max-Age=0/.test(c)));
  // a cookie in the format used before (the whole session, signed), even with a valid signature, opens nothing
  const secret = readFileSync(path.join(DATA, 'keys', 'session-secret'), 'utf8').trim();
  const attackerRow = one('SELECT id, password_hash FROM users WHERE email = ?', attacker.email);
  const oldBody = Buffer.from(JSON.stringify({ uid: attackerRow.id, uv: crypto.createHash('sha256').update(`session:${attackerRow.id}:${attackerRow.password_hash}`).digest('hex').slice(0, 20) })).toString('base64url');
  const oldCookie = `${oldBody}.${crypto.createHmac('sha256', secret).update(oldBody).digest('base64url')}`;
  r = await replay(`lv_session=${oldCookie}`, '/account');
  check('a session cookie from before this change no longer signs anybody in', r.status === 302 && loc(r).startsWith('/signin') && r.headers.getSetCookie().some((c) => /Max-Age=0/.test(c)));
  const before = sessionRows();
  for (const u of ['/', '/tests', '/verify', '/track']) await fetch(BASE + u);
  check('visitors who only look around create no session rows', sessionRows() === before);

  // customer: sign-in moves the session to a new ID, keeps the cart, and sign-out deletes it
  const planted = g.sid;
  const c1 = new Jar(); c1.cookies.set('lv_session', planted);                 // an ID planted in the victim's browser
  r = await c1.post('/signin', attacker);
  check('signing in starts a new session ID and keeps the cart', r.status === 303 && c1.sid && c1.sid !== planted && (await c1.text('/cart')).includes('LOT-ONE'));
  r = await replay(`lv_session=${planted}`, '/account');
  check('the ID from before the sign-in is worth nothing afterwards', r.status === 302 && loc(r).startsWith('/signin') && !one('SELECT 1 AS x FROM sessions WHERE id = ?', sessionKey(planted)));
  const copied = `lv_session=${c1.sid}`;
  check('a copy of the cookie works while the customer is signed in', (await replay(copied, '/account')).status === 200);
  r = await c1.post('/signout');
  check('sign-out answers with a fresh cookie for the flash message only', r.status === 303 && loc(r) === '/signin' && c1.sid !== copied.slice(11));
  check('after sign-out the copied cookie no longer opens the account', (await replay(copied, '/account')).status === 302);
  check('the signed-out session row is deleted', !one('SELECT 1 AS x FROM sessions WHERE id = ?', sessionKey(copied.slice(11))));
  check('the sign-out message is shown once, then the session is gone', (await c1.text('/signin')).includes('You are signed out.') && (await c1.get('/signin')) && !c1.sid);
  // expiry
  const e1 = new Jar();
  await e1.post('/signin', attacker);
  const eSid = e1.sid;
  db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, sessionKey(eSid));
  r = await e1.get('/account');
  check('a session idle past its expiry ends on the server', r.status === 302 && !one('SELECT 1 AS x FROM sessions WHERE id = ?', sessionKey(eSid)));
  // a visit extends the session (at most once an hour)
  const t1 = new Jar();
  await t1.post('/signin', attacker);
  db.prepare('UPDATE sessions SET updated_at = ?, expires_at = ? WHERE id = ?').run(Date.now() - 2 * 3600000, Date.now() + 86400000, sessionKey(t1.sid));
  r = await t1.get('/account');
  const touched = one('SELECT expires_at FROM sessions WHERE id = ?', sessionKey(t1.sid));
  check('a visit after an hour extends the session and renews the cookie', r.status === 200 && touched.expires_at > Date.now() + 29 * 86400000 && r.headers.getSetCookie().some((c) => /Max-Age=2592000/.test(c)));
  r = await t1.get('/account');
  check('a visit within the hour writes nothing', r.headers.getSetCookie().length === 0);

  // customer with two-step sign-in: the ID changes when the code is accepted
  const secretU = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
  db.prepare('UPDATE users SET totp_secret = ?, totp_enabled = 1 WHERE email = ?').run(secretU, attacker.email);
  const two = new Jar();
  r = await two.post('/signin', attacker);
  const halfway = two.sid;
  check('the password step leads to the code step', r.status === 303 && loc(r) === '/signin/code' && !!halfway);
  r = await two.post('/signin/code', { code: await freshCode(secretU, one('SELECT totp_last_step AS s FROM users WHERE email = ?', attacker.email).s) });
  check('after the code the session has a new ID', r.status === 303 && two.sid && two.sid !== halfway && (await two.get('/account')).status === 200);
  check('the half-way ID does not open the account', (await replay(`lv_session=${halfway}`, '/account')).status === 302);
  db.prepare("UPDATE users SET totp_secret = '', totp_enabled = 0 WHERE email = ?").run(attacker.email);

  // admin: login starts a new ID, logout deletes it
  const adm = new Jar();
  await adm.post('/cart/add', { test_id: testId });
  const preAdmin = adm.sid;
  r = await adm.post('/admin/login', ADMIN);
  check('admin sign-in starts a new session ID', r.status === 302 && loc(r) === '/admin' && adm.sid !== preAdmin);
  const admCopy = `lv_session=${adm.sid}`;
  const csrf = csrfOf(await adm.text('/admin'));
  check('a copy of the admin cookie works while signed in', (await replay(admCopy, '/admin/orders')).status === 200);
  r = await adm.post('/admin/logout', { _csrf: csrf });
  check('admin logout answers', r.status === 302 && loc(r) === '/admin/login');
  r = await replay(admCopy, '/admin/orders');
  check('after logout the copied admin cookie is refused', r.status === 302 && loc(r).startsWith('/admin/login'));
  check('the admin session row is deleted', !one('SELECT 1 AS x FROM sessions WHERE id = ?', sessionKey(admCopy.slice(11))));

  // the cart is no longer limited by the size of a cookie: 20 long samples with every add-on fit, the 21st is refused
  const addons = db.prepare("SELECT slug FROM addons WHERE slug != 'rush'").all().map((a) => a.slug);
  const big = new Jar();
  for (let i = 0; i < 20; i++) await big.post('/cart/add', { test_id: testId, declared_amount: 'D'.repeat(40), lot: 'L'.repeat(40), manufacturer: 'M'.repeat(60), addons });
  let cart = await big.text('/cart');
  check('20 samples with long details and every add-on stay in the cart', (cart.match(/name="line"/g) || []).length === 20, String((cart.match(/name="line"/g) || []).length));
  check('the cookie stays small whatever the cart holds', big.sid.length < 100, String(big.sid.length));
  r = await big.post('/cart/add', { test_id: testId });
  cart = await big.text('/cart');
  check('a 21st sample is refused with a message', loc(r) === '/cart' && cart.includes('at most 20 samples') && (cart.match(/name="line"/g) || []).length === 20);

  // new session rows per connection are capped, so a script cannot fill the disk
  const flood = newIp();
  const fresh = [];
  for (let i = 0; i < 1002; i++) fresh.push(new Jar(flood).post('/cart/add', { test_id: testId }).then((x) => x.headers.getSetCookie().some((c) => /^lv_session=[^;]/.test(c))));
  const made = (await Promise.all(fresh)).filter(Boolean).length;
  check('one connection can start at most 1000 sessions in 10 minutes', made === 1000, String(made));
  check('a new connection still gets a session', !!(await (async () => { const j = new Jar(); await j.post('/cart/add', { test_id: testId }); return j.sid; })()));

  // 3. form bodies (sec-12): objects and JSON never reach the routes
  r = await fetch(`${BASE}/contact`, { method: 'POST', headers: { origin: BASE, 'content-type': 'application/json', 'x-forwarded-for': newIp() }, body: JSON.stringify({ name: 'x', email: 'a@example.test', message: { toString: 1 } }) });
  check('a JSON body with a toString object gets 422, not 500', r.status === 422, String(r.status));
  r = await fetch(`${BASE}/contact`, { method: 'POST', headers: { origin: BASE, 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': newIp() }, body: 'name=x&email=a%40example.test&message[toString]=1&toString=2' });
  check('a form field built as an object (message[toString]) reads as empty: 422', r.status === 422, String(r.status));
  check('neither crashed the request', !server.log.includes('[error]'));
  r = await new Jar().post('/cart/add', { test_id: testId, addons: ['endotoxin', 'fentanyl'] });
  check('repeated fields still arrive as a list', r.status === 302);

  // 4. honest lock-out messages (acc-05)
  const owner = { email: 'owner@example.test', password: 'owner-password-1' };
  await new Jar().post('/signup', owner);
  for (let i = 0; i < 20; i++) await new Jar().post('/signin', { email: owner.email, password: `wrong-${i}-password` });
  r = await new Jar().post('/signin', owner);
  let body = await r.text();
  check('after 20 failures from elsewhere the owner is told the address is paused, with the way out', r.status === 429 && body.includes('Sign-in for this address is paused') && body.includes('reset your password'));
  const one9 = new Jar();
  for (let i = 0; i < 8; i++) await one9.post('/signin', { email: `nobody${i}@example.test`, password: 'wrong password' });
  body = await (await one9.post('/signin', { email: 'nobody@example.test', password: 'wrong password' })).text();
  check('a single noisy connection is still told it is the connection', body.includes('Too many attempts from this connection'));

  // 5. order look-ups (sec-02, guest-02): misses are limited per connection, a real order page keeps polling
  const scan = newIp();
  const hit = (url, method = 'GET') => fetch(BASE + url, { method, headers: { 'x-forwarded-for': scan, origin: BASE, 'content-type': 'application/x-www-form-urlencoded' }, body: method === 'POST' ? 'allow_public=1' : undefined, redirect: 'manual' }).then((x) => x.status);
  const s1 = [];
  for (let i = 0; i < 20; i++) s1.push(await hit(`/track?id=ORD-${rnd(5)}`));
  for (let i = 0; i < 10; i++) s1.push(await hit(`/order/ORD-${rnd(5)}`));
  for (let i = 0; i < 5; i++) s1.push(await hit(`/order/ORD-${rnd(5)}/status.json`));
  for (let i = 0; i < 5; i++) s1.push(await hit(`/order/ORD-${rnd(5)}/public`, 'POST'));
  check('40 unknown order IDs are answered normally', s1.every((s) => s === 404 || s === 302), JSON.stringify(tally(s1)));
  const after = { page: await hit(`/order/ORD-${rnd(5)}`), json: await hit(`/order/ORD-${rnd(5)}/status.json`), shipped: await hit(`/order/ORD-${rnd(5)}/shipped`, 'POST'), pub: await hit(`/order/ORD-${rnd(5)}/public`, 'POST'), track: await hit(`/track?id=ORD-${rnd(5)}`) };
  check('then every order route answers 429 to that connection', Object.values(after).every((s) => s === 429), JSON.stringify(after));
  check('even for a real order, so the answer reveals nothing', (await hit(`/order/${exampleNo}`)) === 429 && (await hit(`/order/${exampleNo}/status.json`)) === 429);
  r = await fetch(`${BASE}/order/ORD-${rnd(5)}/status.json`, { headers: { 'x-forwarded-for': scan } });
  check('status.json says so in JSON', r.status === 429 && (await r.json()).error === 'rate_limited' && r.headers.get('retry-after') === '600');
  const poller = newIp();
  const polls = [];
  for (let i = 0; i < 120; i++) polls.push((await fetch(`${BASE}/order/${exampleNo}/status.json`, { headers: { 'x-forwarded-for': poller } })).status);
  check('an open order page polling its status (an hour at 20 s, twice over) is never limited', polls.every((s) => s === 200), JSON.stringify(tally(polls)));
  r = await fetch(`${BASE}/order/${exampleNo}`, { headers: { 'x-forwarded-for': poller } });
  check('the order page itself still opens for that connection, and is not cached (sec-11)', r.status === 200 && r.headers.get('cache-control') === 'no-store');
  r = await fetch(`${BASE}/order/ORD-${rnd(5)}`, { headers: { 'x-forwarded-for': newIp() } });
  check('an unknown order page is not cached either', r.status === 404 && r.headers.get('cache-control') === 'no-store');

  // 6. report look-ups (sec-08) and noindex on the report files (sec-11)
  const rscan = newIp();
  const vhit = (url) => fetch(BASE + url, { headers: { 'x-forwarded-for': rscan }, redirect: 'manual' }).then((x) => x.status);
  const v1 = [];
  for (let i = 0; i < 20; i++) v1.push(await vhit(`/verify/VD-${rnd(6)}-${rnd(4)}`));
  for (let i = 0; i < 10; i++) v1.push(await vhit(`/verify/VD-${rnd(6)}-${rnd(4)}.json`));
  for (let i = 0; i < 5; i++) v1.push(await vhit(`/verify/VD-${rnd(6)}-${rnd(4)}/certificate.pdf`));
  for (let i = 0; i < 5; i++) v1.push(await vhit(`/verify?id=VD-${rnd(6)}-${rnd(4)}`));
  check('40 unknown report IDs are answered with 404', v1.every((s) => s === 404), JSON.stringify(tally(v1)));
  const logBefore = one('SELECT COUNT(*) AS n FROM verify_log WHERE found = 0').n;
  const v2 = { page: await vhit(`/verify/VD-${rnd(6)}-${rnd(4)}`), json: await vhit(`/verify/VD-${rnd(6)}-${rnd(4)}.json`), pdf: await vhit(`/verify/VD-${rnd(6)}-${rnd(4)}/certificate.pdf`), form: await vhit(`/verify?id=VD-${rnd(6)}-${rnd(4)}`), real: await vhit('/verify/VD-DEMO-2025') };
  check('then the report page, JSON, PDF and the form answer 429', Object.values(v2).every((s) => s === 429), JSON.stringify(v2));
  check('and a blocked connection adds nothing to the look-up log', one('SELECT COUNT(*) AS n FROM verify_log WHERE found = 0').n === logBefore);
  const reader = newIp();
  const n0 = one("SELECT COUNT(*) AS n FROM verify_log WHERE public_id = 'VD-DEMO-2025' AND found = 1").n;
  const reloads = [];
  for (let i = 0; i < 50; i++) reloads.push((await fetch(`${BASE}/verify/VD-DEMO-2025`, { headers: { 'x-forwarded-for': reader } })).status);
  check('a real report opens 50 times in a row', reloads.every((s) => s === 200), JSON.stringify(tally(reloads)));
  check('50 reloads from one connection count as one look-up', one("SELECT COUNT(*) AS n FROM verify_log WHERE public_id = 'VD-DEMO-2025' AND found = 1").n === n0 + 1);
  await fetch(`${BASE}/verify/VD-DEMO-2025`, { headers: { 'x-forwarded-for': newIp() } });
  const shown = (await (await fetch(`${BASE}/verify/VD-DEMO-2025`, { headers: { 'x-forwarded-for': reader } })).text()).match(/Looked up (\d+) time/);
  check('another connection counts once more (and the page, where it shows the count, agrees)', one("SELECT COUNT(*) AS n FROM verify_log WHERE public_id = 'VD-DEMO-2025' AND found = 1").n === n0 + 2 && (!shown || Number(shown[1]) === n0 + 2), shown ? shown[0] : 'no count shown');
  const priv = one('SELECT public_id FROM certificates WHERE is_public = 0 LIMIT 1').public_id;
  for (const sfx of ['.json', '/qr.png', '/certificate.pdf', '/attachment']) {
    r = await fetch(`${BASE}/verify/${priv}${sfx}`, { method: sfx === '.json' ? 'GET' : 'HEAD', headers: { 'x-forwarded-for': newIp() } });
    check(`${sfx.slice(1)} of an unlisted report carries X-Robots-Tag: noindex`, (r.headers.get('x-robots-tag') || '').includes('noindex'), `${r.status} ${r.headers.get('x-robots-tag')}`);
  }
  r = await fetch(`${BASE}/verify/VD-DEMO-2025/certificate.pdf`, { method: 'HEAD', headers: { 'x-forwarded-for': newIp() } });
  check('the PDF of a sample report carries noindex', (r.headers.get('x-robots-tag') || '').includes('noindex'));

  // 7. the one-time checkout token (guest-08)
  const buyer = new Jar();
  await buyer.post('/cart/add', { test_id: testId });
  const coPage = await buyer.text('/checkout');
  const cot = (coPage.match(/name="cot" value="([^"]+)"/) || [])[1] || '';
  check('the checkout form carries a one-time token', cot.length >= 12);
  const ordersBefore = one('SELECT COUNT(*) AS n FROM orders').n;
  const form = { email: 'double@example.test', method: 'crypto:USDT', confirm: '1', cot };
  const [p1, p2] = await Promise.all([buyer.post('/checkout', form), buyer.post('/checkout', form)]);
  const placedNo = (loc(p1).match(/ORD-[A-Z0-9]{5}/) || [''])[0];
  check('two submits at once create one order', one('SELECT COUNT(*) AS n FROM orders').n === ordersBefore + 1, String(one('SELECT COUNT(*) AS n FROM orders').n - ordersBefore));
  check('both answers lead to that order', p1.status === 303 && p2.status === 303 && !!placedNo && loc(p1) === loc(p2), `${loc(p1)} | ${loc(p2)}`);
  r = await buyer.post('/checkout', form);
  check('submitting the same form again later also leads to it', r.status === 303 && loc(r) === `/order/${placedNo}?placed=1` && one('SELECT COUNT(*) AS n FROM orders').n === ordersBefore + 1);
  await sleep(300);
  check('one order-received email', one("SELECT COUNT(*) AS n FROM emails WHERE to_addr = 'double@example.test' AND kind = 'placed'").n === 1);
  await buyer.post('/cart/add', { test_id: testId });
  const cot2 = ((await buyer.text('/checkout')).match(/name="cot" value="([^"]+)"/) || [])[1] || '';
  r = await buyer.post('/checkout', { ...form, cot: cot2 });
  check('the next checkout has a new token and makes a new order', cot2 && cot2 !== cot && r.status === 303 && !loc(r).includes(placedNo) && one('SELECT COUNT(*) AS n FROM orders').n === ordersBefore + 2);

  // 8. robots.txt, the sitemap and the design mockups (content-15, content-06)
  const robots = await (await fetch(`${BASE}/robots.txt`)).text();
  const sitemap = await (await fetch(`${BASE}/sitemap.xml`)).text();
  check('robots.txt keeps tracking look-ups out but allows the /track page the sitemap lists', robots.includes('Disallow: /track?\n') && !/Disallow: \/track\n/.test(robots) && sitemap.includes(`${BASE}/track<`));
  check('robots.txt disallows /preview', robots.includes('Disallow: /preview\n'));
  const pv = await fetch(`${BASE}/preview/`);
  const pvHtml = await pv.text();
  check('/preview is served with X-Robots-Tag: noindex and the mockup note', pv.status === 200 && (pv.headers.get('x-robots-tag') || '').includes('noindex') && pvHtml.includes('Design mockup, not the live site.'));
  const htmlFiles = [];
  const walk = (dir) => { for (const f of readdirSync(dir)) { const p = path.join(dir, f); if (statSync(p).isDirectory()) walk(p); else if (f.endsWith('.html')) htmlFiles.push(p); } };
  walk(path.join(ROOT, 'public', 'preview'));
  const unmarked = htmlFiles.filter((f) => !/<body[^>]*>\s*<div class="mock-note" role="note"[^>]*><b>Design mockup, not the live site\.<\/b>[^<]*made up[^<]*sample reports/.test(readFileSync(f, 'utf8')));
  check(`every mockup page opens with the note (${htmlFiles.length} pages)`, htmlFiles.length > 10 && unmarked.length === 0, unmarked.map((f) => path.relative(ROOT, f)).join(', '));

  // 9. admin sign-in (sec-09, admin-05): two-step changes end other sessions, a code works once, an account-wide limit
  const a1 = new Jar(), a2 = new Jar();
  await a1.post('/admin/login', ADMIN); await a2.post('/admin/login', ADMIN);
  let tok = csrfOf(await a1.text('/admin/security'));
  await a1.post('/admin/security/totp/start', { _csrf: tok });
  const secretA = one('SELECT totp_secret FROM admin WHERE id = 1').totp_secret;
  r = await a1.post('/admin/security/totp/confirm', { _csrf: tok, code: await freshCode(secretA, one('SELECT totp_last_step AS s FROM admin WHERE id = 1').s) });
  check('turning on two-step sign-in keeps this admin session', r.status === 302 && (await a1.get('/admin')).status === 200 && one('SELECT totp_enabled AS e FROM admin WHERE id = 1').e === 1);
  check('and ends every other admin session', (await a2.get('/admin')).status === 302);
  const step0 = one('SELECT totp_last_step AS s FROM admin WHERE id = 1').s;
  const adminIp = newIp();
  const code = await freshCode(secretA, step0);
  const l1 = await new Jar(adminIp).post('/admin/login', { ...ADMIN, code });
  const l2 = await new Jar(adminIp).post('/admin/login', { ...ADMIN, code });
  check('an admin code works once', l1.status === 302 && loc(l1) === '/admin' && l2.status === 401, `${l1.status} ${l2.status}`);
  const a3 = new Jar(adminIp);
  await a3.post('/admin/login', { ...ADMIN, code: await freshCode(secretA, one('SELECT totp_last_step AS s FROM admin WHERE id = 1').s) });
  tok = csrfOf(await a3.text('/admin/security'));
  r = await a3.post('/admin/security/totp/disable', { _csrf: tok, current: ADMIN.password });
  check('turning it off keeps this session and ends the others', r.status === 302 && (await a3.get('/admin')).status === 200 && (await a1.get('/admin')).status === 302 && one('SELECT totp_enabled AS e FROM admin WHERE id = 1').e === 0);
  // 20 failures per 15 minutes for the account; one is already counted (the replayed code above)
  const fails = [];
  for (let i = 0; i < 25; i++) fails.push((await new Jar().post('/admin/login', { email: ADMIN.email, password: `wrong-${i}-password` })).status);
  check('wrong admin passwords from many connections: 20 failures in all, then the account pauses', fails.slice(0, 19).every((s) => s === 401) && fails.slice(19).every((s) => s === 429), fails.join(','));
  r = await new Jar().post('/admin/login', ADMIN);
  body = await r.text();
  check('while paused even the right password from a new connection waits, and the message says why', r.status === 429 && body.includes('Sign-in to this account is paused'));
  r = await new Jar(adminIp).post('/admin/login', ADMIN);
  check('the connection the administrator signed in from before still gets in', r.status === 302 && loc(r) === '/admin');

  // 10. Secure cookie and HSTS follow an https address, without NODE_ENV (sec-10)
  const port2 = await freePort();
  const data2 = mkdtempSync(path.join(tmpdir(), 'lab-security-https-'));
  const env2 = { ...process.env, PORT: String(port2), DATA_DIR: data2, DOMAIN: 'lab.example.com', BASE_URL: '', NODE_ENV: '', SEED_SAMPLE_CERTIFICATES: 'false', SMTP_HOST: '' };
  delete env2.BASE_URL; delete env2.NODE_ENV;
  second = startServer(env2);
  second.data = data2;
  await waitUp(`http://127.0.0.1:${port2}`);
  r = await fetch(`http://127.0.0.1:${port2}/signup`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'email=s10%40example.test&password=a-long-password-1', redirect: 'manual' });
  check('with DOMAIN set and no NODE_ENV the session cookie is Secure', r.status === 303 && r.headers.getSetCookie().some((c) => /^lv_session=[^;]+;.*; Secure/.test(c)), r.headers.getSetCookie().join(' | '));
  check('and HSTS is sent', /max-age=\d+/.test(r.headers.get('strict-transport-security') || ''));
  check('a plain-http local run sends neither', !(await fetch(`${BASE}/`)).headers.get('strict-transport-security'));

  // 11. many new guests behind one address (security-n6): past the limit the next one is told so, not silently
  // dropped; a visitor who signs in or already has a session is not affected
  r = await new Jar(flood).post('/cart/add', { test_id: testId, lot: 'NEXT-GUEST' });
  body = await r.text();
  check('past the limit a new guest from that address gets 429 with an explanation, not an empty order', r.status === 429 && body.includes('Too many new visitors came from this connection') && r.headers.get('retry-after') === '600' && r.headers.getSetCookie().length === 0, String(r.status));
  check('the limit is logged once, without the address', (server.log.match(/\[sessions\]/g) || []).length === 1 && !server.log.includes(flood));
  const behind = new Jar(flood);
  r = await behind.post('/signin', attacker);
  const signedBehind = r.status === 303 && !!behind.sid;
  r = await behind.post('/cart/add', { test_id: testId, lot: 'BEHIND-NAT' });
  check('signing in from that address still works, and the signed-in visitor can add a sample', signedBehind && r.status === 302 && (await behind.text('/cart')).includes('BEHIND-NAT'));

  // 12. order IDs through accounts (sec-02, guest-02): sign-in with an order and attaching an order share the
  // per-connection limit on unknown order IDs with /order and /track
  const prober = new Jar();
  const pacct = { email: 'prober@example.test', password: 'prober-password-1' };
  await prober.post('/signup', pacct);
  await prober.post('/signout', {});
  const pmiss = [];
  for (let i = 0; i < 35; i++) pmiss.push((await prober.get(`/track?id=ORD-${rnd(5)}`)).status);
  const flashes = [];
  for (let i = 0; i < 5; i++) {
    const j = new Jar(prober.ip);
    r = await j.post('/signin', { ...pacct, order: `ORD-${rnd(5)}` });
    pmiss.push(r.status);
    flashes.push(((await j.text('/account')).match(/No order matches ORD-[A-Z0-9]{5}/) || [''])[0]);
  }
  check('35 unknown IDs on /track and 5 sign-ins with an unknown order ID are answered normally', pmiss.slice(0, 35).every((s) => s === 404) && pmiss.slice(35).every((s) => s === 303) && flashes.every(Boolean), JSON.stringify(tally(pmiss)));
  check('the sign-ins counted as misses: /order and /track now answer 429 to that connection', (await prober.get(`/order/ORD-${rnd(5)}`)).status === 429 && (await prober.get(`/track?id=ORD-${rnd(5)}`)).status === 429);
  const flashFor = async (order) => { const j = new Jar(prober.ip); const res = await j.post('/signin', { ...pacct, order }); return { status: res.status, text: ((await j.text('/account')).match(/Order ORD-[A-Z0-9]{5} was not added[^<]*/) || [''])[0], j }; };
  const fUnknown = await flashFor(`ORD-${rnd(5)}`), fReal = await flashFor(placedNo);
  check('a blocked connection still signs in, and is told the order was not looked up', fUnknown.status === 303 && fUnknown.text.includes('too many order lookups from this connection'), fUnknown.text);
  check('the answer is the same for a real order, so it reveals nothing', fReal.status === 303 && fReal.text.replace(placedNo, 'X') === fUnknown.text.replace(/ORD-[A-Z0-9]{5}/, 'X') && one('SELECT user_id FROM orders WHERE order_no = ?', placedNo).user_id === null, fReal.text);
  r = await fReal.j.post('/account/orders/attach', { order: placedNo });
  body = await r.text();
  check('attaching an order from that connection answers 429 too, for a real order as well', r.status === 429 && body.includes('Too many order lookups from this connection') && (await fReal.j.post('/account/orders/attach', { order: `ORD-${rnd(5)}` })).status === 429);
  const attacher = new Jar();
  await attacher.post('/signup', { email: 'attacher@example.test', password: 'attacher-password-1' });
  const amiss = [];
  for (let i = 0; i < 31; i++) amiss.push((await attacher.get(`/track?id=ORD-${rnd(5)}`)).status);
  for (let i = 0; i < 9; i++) amiss.push((await attacher.post('/account/orders/attach', { order: `ORD-${rnd(5)}` })).status);
  check('unknown IDs on /account/orders/attach are answered with 404', amiss.slice(31).every((s) => s === 404), JSON.stringify(tally(amiss)));
  check('and count as misses: /order then answers 429 to that connection', (await attacher.get(`/order/ORD-${rnd(5)}`)).status === 429 && (await attacher.post('/account/orders/attach', { order: `ORD-${rnd(5)}` })).status === 429);

  // 13. the QR image and the attachment take a report ID too (sec-08): same gate, a 404 counts as a miss
  const qscan = newIp();
  const qget = (url) => fetch(BASE + url, { headers: { 'x-forwarded-for': qscan }, redirect: 'manual' });
  const q1 = [];
  for (let i = 0; i < 40; i++) q1.push((await qget(`/verify/VD-${rnd(6)}-${rnd(4)}/qr.png`)).status);
  check('40 unknown IDs on qr.png are answered with 404', q1.every((s) => s === 404), JSON.stringify(tally(q1)));
  const q2 = { unknown: (await qget(`/verify/VD-${rnd(6)}-${rnd(4)}/qr.png`)).status, real: (await qget('/verify/VD-DEMO-2025/qr.png')).status, attachment: (await qget('/verify/VD-DEMO-2025/attachment')).status, page: (await qget('/verify/VD-DEMO-2025')).status };
  check('then qr.png, the attachment and the report page answer 429, even for a real report', Object.values(q2).every((s) => s === 429), JSON.stringify(q2));
  const ascan = newIp();
  const a1s = [];
  for (let i = 0; i < 40; i++) a1s.push((await fetch(`${BASE}/verify/VD-${rnd(6)}-${rnd(4)}/attachment`, { headers: { 'x-forwarded-for': ascan } })).status);
  r = await fetch(`${BASE}/verify/VD-DEMO-2025`, { headers: { 'x-forwarded-for': ascan } });
  check('40 attachment misses also block the connection', a1s.every((s) => s === 404) && r.status === 429, `${JSON.stringify(tally(a1s))} then ${r.status}`);
  r = await fetch(`${BASE}/verify/VD-DEMO-2025/qr.png`, { headers: { 'x-forwarded-for': newIp() } });
  check('a real QR image still opens from another connection', r.status === 200 && r.headers.get('content-type') === 'image/png');
  // reg-3: QR images of real reports have a budget of their own (an order page shows one per report): they never use up
  // the look-ups that open the reports
  const qviewer = newIp();
  const vget = (url) => fetch(BASE + url, { headers: { 'x-forwarded-for': qviewer } });
  const qr1 = [];
  for (let i = 0; i < 320; i++) qr1.push((await vget('/verify/VD-DEMO-2025/qr.png')).status);
  const qrAfter = { page: (await vget('/verify/VD-DEMO-2025')).status, json: (await vget('/verify/VD-DEMO-2025.json')).status };
  check('reg-3: 320 real QR images from one connection are all served, and the report page and JSON still open', qr1.every((s) => s === 200) && qrAfter.page === 200 && qrAfter.json === 200, `${JSON.stringify(tally(qr1))} ${JSON.stringify(qrAfter)}`);
  for (let i = 0; i < 280; i++) qr1.push((await vget('/verify/VD-DEMO-2025/qr.png')).status);
  const over = (await vget('/verify/VD-DEMO-2025/qr.png')).status;
  check('reg-3: the QR budget is 600 per 10 minutes; past it only the QR images answer 429', qr1.every((s) => s === 200) && over === 429 && (await vget('/verify/VD-DEMO-2025')).status === 200, `${JSON.stringify(tally(qr1))} then ${over}`);

  // 14. the design mockups (content-06): never served through /static, however the path is spelled
  const spellings = ['/static/preview/index.html', '/static//preview/index.html', '/static/preview%2Findex.html', '/static/%70review/index.html', '/static/css/..%2Fpreview/index.html', '/static/PREVIEW/index.html', '/static/preview/'];
  const sp = {};
  for (const u of spellings) sp[u] = (await fetch(BASE + u, { redirect: 'manual' })).status;
  check('the mockups are not reachable under /static', Object.values(sp).every((s) => s === 404), JSON.stringify(sp));
  check('other static files still are', (await fetch(`${BASE}/static/css/theme.css`)).status === 200);

  // 15. a refused cross-site post gets the site's error page and changes nothing (security-n7)
  const shopper = new Jar();
  await shopper.post('/cart/add', { test_id: testId, lot: 'FLASH-WAITS' });
  r = await fetch(`${BASE}/cart/remove`, { method: 'POST', headers: { cookie: shopper.header(), origin: 'https://evil.example', 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': shopper.ip }, body: 'index=0', redirect: 'manual' });
  body = await r.text();
  check('a refused cross-site post gets the error page of the site, marked noindex', r.status === 403 && body.includes('Form not accepted') && body.includes('<meta name="robots" content="noindex">') && r.headers.getSetCookie().length === 0, String(r.status));
  cart = await shopper.text('/cart');
  check('the cart and the waiting message are untouched', cart.includes('FLASH-WAITS') && /added to your order/.test(cart));

  // 16. admin forms, multipart included (sec-12): only string fields reach the routes; no field name crashes a route
  const fadm = new Jar(adminIp);
  r = await fadm.post('/admin/login', ADMIN);
  const atok = csrfOf(await fadm.text('/admin/security'));
  check('the admin signs in for the form checks', r.status === 302 && atok.length >= 16, String(r.status));
  const multi = (url, fields) => { const fd = new FormData(); for (const [k, v] of fields) fd.append(k, v); return fetch(`${BASE}${url}${url.includes('?') ? '&' : '?'}_csrf=${encodeURIComponent(atok)}`, { method: 'POST', headers: { cookie: fadm.header(), origin: BASE, 'x-forwarded-for': fadm.ip }, body: fd, redirect: 'manual' }); };
  r = await multi('/admin/certificates/save', [['key[toString]', '1']]);
  check('a multipart field named key[toString] on the report editor no longer gives 500', r.status < 500, String(r.status));
  r = await fadm.post('/admin/certificates/new', { _csrf: atok, test: String(testId), amount: '10 mg' });
  const dkey = ((await fadm.text(loc(r))).match(/name="key" value="([^"]+)"/) || [])[1] || '';
  r = await multi('/admin/certificates/save', [['key', dkey], ['rows_sent', '1'], ['title', 'Kept title'], ['manufacturer[toString]', '1'], ['analyst[a][b]', 'x'], ['__proto__[polluted]', '1'], ['toString', '1'],
    ['row_test[]', 'Identity'], ['row_method[]', 'LC-MS'], ['row_result[]', 'Matches'], ['row_spec[]', 'Matches'], ['row_outcome[]', 'PASS'],
    ['row_test[]', 'Purity'], ['row_method[]', 'HPLC'], ['row_result[]', '99 %'], ['row_spec[]', '98 %'], ['row_outcome[]', 'PASS'], ['action', 'draft']]);
  const saved = JSON.parse((one('SELECT value FROM settings WHERE key = ?', `report_draft:${dkey}`) || { value: '{}' }).value);
  check('a multipart save keeps repeated fields as lists and drops crafted ones', r.status < 500 && !!dkey && saved.form && saved.form.rows.length === 2 && saved.form.title === 'Kept title' && typeof saved.form.analyst === 'string', `${r.status} ${JSON.stringify(saved.form && { rows: saved.form.rows.length, title: saved.form.title, analyst: saved.form.analyst })}`);
  const ids = {
    no: placedNo, test: testId, cert: 'VD-DEMO-2025', cat: one('SELECT id FROM categories LIMIT 1').id, addon: one('SELECT id FROM addons LIMIT 1').id, email: one('SELECT id FROM emails LIMIT 1').id,
  };
  const routes = ['/admin/setup', '/admin/login', '/admin/samples/example-order', `/admin/orders/${ids.no}/status`, `/admin/orders/${ids.no}/tracking`, `/admin/orders/${ids.no}/note`, `/admin/orders/${ids.no}/email`,
    '/admin/tests/new', `/admin/tests/${ids.test}`, '/admin/tests/categories', `/admin/tests/categories/${ids.cat}`, '/admin/tests/addons', `/admin/tests/addons/${ids.addon}`,
    '/admin/certificates/new', '/admin/certificates/save', '/admin/certificates/issue', '/admin/certificates/discard', `/admin/certificates/${ids.cert}/public`, `/admin/certificates/${ids.cert}/revoke`, `/admin/certificates/${ids.cert}/report`,
    '/admin/settings', '/admin/settings/test-email', `/admin/emails/${ids.email}/resend`, '/admin/security/password', '/admin/security/totp/start', '/admin/security/totp/cancel', '/admin/security/totp/confirm', '/admin/security/totp/disable',
    `/admin/tests/addons/${ids.addon}/delete`, `/admin/tests/categories/${ids.cat}/delete`, `/admin/tests/${ids.test}/delete`, '/admin/samples/purge', '/admin/logout'];
  const names = ['key', 'title', 'name', 'email', 'password', 'current', 'new_password', 'code', 'token', 'q', 'note', 'reason', 'reference', 'carrier', 'tracking', 'admin_note', 'status', 'notify', 'to', 'price', 'slug', 'category_id', 'kind', 'description', 'summary', 'sort', 'active', 'action', 'preset', 'rows_sent', 'row_test', 'row_outcome', 'stamp', 'back', 'amount', 'lot', 'manufacturer', 'test', 'sample', 'is_public', 'allow', 'brand_name', 'smtp_host', 'analyst', 'confirm'];
  const crafted = (variant) => [...names.map((n) => [variant ? `${n}[a][b]` : `${n}[toString]`, '1']), ['__proto__[polluted]', '1'], ['constructor[prototype][polluted]', '1'], ['toString', '1'], ['valueOf', '1'], ['hasOwnProperty', '1']];
  const fuzz = {};
  for (const url of routes) {
    for (const variant of [0, 1]) {
      const body = new URLSearchParams([['_csrf', atok], ...crafted(variant)]);
      const u = await fetch(`${BASE}${url}?_csrf=${encodeURIComponent(atok)}`, { method: 'POST', headers: { cookie: fadm.header(), origin: BASE, 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': fadm.ip }, body, redirect: 'manual' });
      const m = await multi(url, crafted(variant));
      for (const st of [u.status, m.status]) if (st >= 500) fuzz[url] = st;
    }
  }
  check(`crafted fields on all ${routes.length} admin form routes, urlencoded and multipart, give no 5xx`, Object.keys(fuzz).length === 0, JSON.stringify(fuzz));
  check('and nothing in the log is an error', !server.log.includes('[error]'), (server.log.match(/\[error\][^\n]*/) || [''])[0]);

  // 17. production: no mockups at all, and a proxy that does not pass the original Host (security-n7, rv-j-02)
  const port3 = await freePort();
  const data3 = mkdtempSync(path.join(tmpdir(), 'lab-security-prod-'));
  third = startServer({ ...process.env, PORT: String(port3), DATA_DIR: data3, DOMAIN: 'lab.example.com', BASE_URL: '', NODE_ENV: 'production', SEED_SAMPLE_CERTIFICATES: 'false', SMTP_HOST: '' });
  third.data = data3;
  await waitUp(`http://127.0.0.1:${port3}`);
  const P3 = `http://127.0.0.1:${port3}`;
  const prod = { root: (await fetch(`${P3}/preview/`)).status, index: (await fetch(`${P3}/preview/index.html`)).status, bare: (await fetch(`${P3}/preview`)).status, viaStatic: (await fetch(`${P3}/static/preview/index.html`)).status };
  check('with NODE_ENV=production /preview answers 404', Object.values(prod).every((s) => s === 404), JSON.stringify(prod));
  check('and robots.txt still disallows it', (await (await fetch(`${P3}/robots.txt`)).text()).includes('Disallow: /preview\n'));
  const tid3 = (await (await fetch(`${P3}/test/bpc-157`)).text()).match(/name="test_id" value="(\d+)"/);
  const viaProxy = (origin) => fetch(`${P3}/cart/add`, { method: 'POST', headers: { origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' }, body: `test_id=${tid3 ? tid3[1] : 1}`, redirect: 'manual' });
  r = await viaProxy('https://lab.example.com');
  check('a same-origin post whose Origin is the public address passes, whatever Host the proxy forwards', r.status === 302 && loc(r).endsWith('/cart'), `${r.status} ${loc(r)}`);
  r = await fetch(`${P3}/signin`, { method: 'POST', headers: { origin: 'https://lab.example.com', 'content-type': 'application/x-www-form-urlencoded' }, body: 'email=a%40example.test&password=xxxxxxxxxxxx', redirect: 'manual' });
  check('the sign-in form behind such a proxy is answered normally', r.status === 401, String(r.status));
  const other = { evil: (await viaProxy('https://evil.example')).status, lookalike: (await viaProxy('https://lab.example.com.evil.example')).status, port: (await viaProxy('https://lab.example.com:8443')).status };
  check('another origin is still refused there', Object.values(other).every((s) => s === 403), JSON.stringify(other));
} catch (e) {
  failed++; results.push('  FAIL  test run aborted  ->  ' + (e.stack || e));
} finally {
  server.kill();
  if (second) second.kill();
  if (third) third.kill();
  await sleep(300);
  try { db.close(); } catch { /* already closed */ }
  try { rmSync(DATA, { recursive: true, force: true }); } catch { /* temp dir is cleaned by the OS otherwise */ }
  if (second) try { rmSync(second.data, { recursive: true, force: true }); } catch { /* idem */ }
  if (third) try { rmSync(third.data, { recursive: true, force: true }); } catch { /* idem */ }
}

console.log(results.join('\n'));
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) console.log('\nServer log (tail):\n' + server.log.split('\n').slice(-25).join('\n'));
process.exit(failed ? 1 : 0);
