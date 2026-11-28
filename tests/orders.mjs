// Regression checks for orders: the cart, the checkout, the order page and what an account shows of them.
// `node --disable-warning=ExperimentalWarning tests/orders.mjs`
// Starts the server on a free port with its own data directory and plays guests, customers and the laboratory
// over HTTP; the laboratory's side (status changes, reports) runs through the application's own modules.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = await new Promise((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(path.join(tmpdir(), 'lab-orders-'));
const ENV = {
  ...process.env, PORT: String(PORT), DATA_DIR: DATA, BASE_URL: BASE, NODE_ENV: 'test', DOMAIN: '',
  ADMIN_EMAIL: 'admin@example.test', ADMIN_PASSWORD: 'test-password-123', SEED_PLACEHOLDER_WALLETS: 'true',
  SMTP_HOST: '',                                   // no mail server: every message is only stored in the outbox
};

let passed = 0, failed = 0;
const results = [];
function check(name, cond, detail = '') {
  if (cond) { passed++; results.push(`  ok    ${name}`); } else { failed++; results.push(`  FAIL  ${name}${detail ? '  ->  ' + detail : ''}`); }
}

// ---- helpers ------------------------------------------------------------------------------
let nextIp = 10;
class Jar {                                        // one visitor: a cookie jar and an address of its own
  constructor() { this.cookies = new Map(); this.ip = `10.2.0.${nextIp++}`; }
  header() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) { for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.cookies.set(kv.slice(0, i), kv.slice(i + 1)); } }
  async get(url) { const res = await fetch(BASE + url, { headers: { cookie: this.header(), 'x-forwarded-for': this.ip }, redirect: 'manual' }); this.store(res); return res; }
  async post(url, form = {}) {
    const body = form instanceof URLSearchParams ? form : new URLSearchParams(form);
    const res = await fetch(BASE + url, { method: 'POST', headers: { cookie: this.header(), 'content-type': 'application/x-www-form-urlencoded', origin: BASE, 'x-forwarded-for': this.ip }, body, redirect: 'manual' });
    this.store(res); return res;
  }
  async text(url) { return (await this.get(url)).text(); }
}
const loc = (res) => res.headers.get('location') || '';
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
const sql = async (query, ...params) => JSON.parse(await lab(`const { all } = require('./src/db'); console.log(JSON.stringify(all(${q(query)}, ...${JSON.stringify(params)})));`));
const one = async (query, ...params) => (await sql(query, ...params))[0] || null;
const mainOf = (html) => html.slice(html.indexOf('<main'), html.indexOf('</main>'));
const words = (html) => mainOf(html).replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const testId = async (slug) => (await one('SELECT id FROM tests WHERE slug = ?', slug)).id;
async function addToCart(jar, slug, addons = [], extra = {}) {
  const form = new URLSearchParams({ test_id: String(await testId(slug)), declared_amount: '10 mg', ...extra });
  for (const a of addons) form.append('addons', a);
  return jar.post('/cart/add', form);
}
// A guest (or signed-in) order placed through the real cart and checkout.
async function placeOrder(jar, items, { email = '', allow_public = '' } = {}) {
  for (const it of items) await addToCart(jar, it.slug, it.addons || []);
  const res = await jar.post('/checkout', { email, method: 'crypto:USDT', confirm: '1', allow_public });
  const m = /\/order\/(ORD-[A-Z0-9]{5})/.exec(loc(res));
  if (!m) throw new Error(`checkout failed: ${res.status}`);
  return m[1];
}
const advance = (no, statuses, extra = {}) => lab(`const o = require('./src/orders'); const { get } = require('./src/db'); const order = get('SELECT * FROM orders WHERE order_no = ?', ${q(no)});
  for (const s of ${JSON.stringify(statuses)}) await o.setStatus(order.id, s, { actor: 'test', notify: false, ...${JSON.stringify(extra)} });`);
const issue = (no, index = 0, isPublic = false) => lab(`const o = require('./src/orders'); const c = require('./src/certs'); const { get } = require('./src/db');
  const order = get('SELECT * FROM orders WHERE order_no = ?', ${q(no)}); const s = o.samplesOf(order.id)[${index}];
  const id = c.issueCertificate({ sampleId: s.id, isPublic: ${isPublic}, input: { hplc_purity_pct: 99.12, content_mg: 9.71, peaks: [{ rt: 7.9, area_pct: 99.12, name: s.test_name }] } });
  await o.syncCertificateStatus(order.id, 'test'); console.log(id);`);
const owner = async (no) => { const o = await one('SELECT user_id FROM orders WHERE order_no = ?', no); return o ? String(o.user_id) : 'missing'; };
async function lastMail(to, kind) {
  for (let i = 0; i < 10; i++) { const list = await sql('SELECT body_text FROM emails WHERE to_addr = ? AND kind = ? ORDER BY id', to, kind); if (list.length) return list[list.length - 1]; await sleep(150); }
  return null;
}
const tokenIn = (mail, route) => ((mail ? mail.body_text : '').match(new RegExp(`/${route}/([A-Za-z0-9_-]+)`)) || [])[1] || '';
async function signUp(jar, email, extra = {}) { return jar.post('/signup', { email, password: 'a long enough password', ...extra }); }
async function confirm(email) {
  const token = tokenIn(await lastMail(email, 'account_verify'), 'account/confirm');
  return new Jar().post(`/account/confirm/${token}`);
}
const flashes = (html) => [...html.matchAll(/data-flash[^>]*>([^<]*)</g)].map((m) => m[1]).join(' | ') || html;

// ---- start the app ------------------------------------------------------------------------
let log = '';
function start() {
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: ROOT, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => { log += d; }); p.stderr.on('data', (d) => { log += d; });
  return p;
}
async function up() { for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + '/healthz')).ok) return; } catch { /* not up yet */ } await sleep(250); } }
let server = start();
await up();

try {
  // 1. the promised turnaround follows what was ordered (content-08, guest-04)
  const days = async (slug) => (await one('SELECT turnaround_days FROM tests WHERE slug = ?', slug)).turnaround_days;
  const sterility = Number(/adds (\d+) days/i.exec((await one("SELECT description FROM addons WHERE slug = 'sterility'")).description)[1]);
  const said = (html) => (words(html).match(/Results (in about \d+ working days|within \d+ hours of receipt)/) || [''])[0];
  let j = new Jar();
  await addToCart(j, 'bpc-157');
  check('a plain analysis promises its own turnaround', said(await j.text('/cart')) === `Results in about ${await days('bpc-157')} working days` && said(await j.text('/checkout')) === `Results in about ${await days('bpc-157')} working days`, said(await j.text('/cart')));
  j = new Jar();
  await addToCart(j, 'blind-peptide-screening', ['sterility']);
  const slow = (await days('blind-peptide-screening')) + sterility;
  check('a screening with sterility testing adds the 14 days to the screening\'s turnaround (cart)', said(await j.text('/cart')) === `Results in about ${slow} working days`, said(await j.text('/cart')));
  check('and the checkout says the same', said(await j.text('/checkout')) === `Results in about ${slow} working days`);
  j = new Jar();
  await addToCart(j, 'retatrutide', ['rush']);
  check('rush promises results within 48 hours of receipt', said(await j.text('/cart')) === 'Results within 48 hours of receipt' && said(await j.text('/checkout')) === 'Results within 48 hours of receipt', said(await j.text('/cart')));
  await addToCart(j, 'blind-peptide-screening');
  check('an order takes as long as its slowest sample', said(await j.text('/cart')) === `Results in about ${await days('blind-peptide-screening')} working days`, said(await j.text('/cart')));

  const rushJar = new Jar();
  const rushNo = await placeOrder(rushJar, [{ slug: 'retatrutide', addons: ['rush'] }], { email: 'rush@example.test' });
  let page = words(await rushJar.text(`/order/${rushNo}`));
  check('the order page of a rush order shows "within 48 h" in the stepper', /Report within 48 h/.test(page) && !/about \d+ days/.test(page));
  await advance(rushNo, ['paid', 'in_transit', 'received']);
  page = words(await rushJar.text(`/order/${rushNo}`));
  check('a received rush order promises the report within 48 hours', /The report follows within 48 hours of arrival\./.test(page) && /One signed report per sample, within 48 hours of receipt\./.test(page) && !/working days/.test(page));
  const sterNo = await placeOrder(new Jar(), [{ slug: 'blind-steroid-screening-oil', addons: ['sterility'] }]);
  await advance(sterNo, ['paid', 'in_transit', 'received']);
  page = words(await new Jar().text(`/order/${sterNo}`));
  const oil = (await days('blind-steroid-screening-oil')) + sterility;
  check('a received order with sterility testing promises the longer turnaround', page.includes(`The report follows about ${oil} working days after arrival.`) && page.includes(`One signed report per sample, about ${oil} working days after we receive it.`) && page.includes(`Report about ${oil} working days`));

  // 2. a stale edit form never overwrites another sample (guest-07)
  j = new Jar();
  await addToCart(j, 'semaglutide', [], { declared_amount: 'A-5mg' });
  await addToCart(j, 'bpc-157', [], { declared_amount: 'B-5mg' });
  await addToCart(j, 'tirzepatide', [], { declared_amount: 'C-5mg' });
  check('the edit link of a cart line opens a form that replaces that line', (await j.text('/test/bpc-157?edit=1')).includes('name="replace" value="1"'));
  await j.post('/cart/remove', { index: '0' });
  let res = await addToCart(j, 'bpc-157', [], { declared_amount: 'B-EDITED', replace: '1' });
  let cart = words(await j.text('/cart'));
  check('after the cart changed, the stale edit does not replace another sample', cart.includes('C-5mg') && cart.includes('B-5mg') && cart.includes('B-EDITED'), cart.slice(0, 300));
  await addToCart(j, 'bpc-157', [], { declared_amount: 'B-AGAIN', replace: '0' });
  cart = words(await j.text('/cart'));
  check('an edit of a line that still holds the same test replaces it', cart.includes('B-AGAIN') && !cart.includes('B-5mg') && cart.includes('C-5mg'));

  // 3. the checkout: step bar and card markers agree, the stablecoin text and the FAQ match the payment rule
  //    (guest-14, content-21, content-19)
  let html = await j.text('/checkout');
  check('the checkout marks "Pay" as the current step', /<span class="on"[^>]*><i>2<\/i>Pay<\/span>/.test(html) && !/<span class="on"><i>1<\/i>Review/.test(html));
  check('the checkout cards carry no numbers that clash with the step bar', !/class="cstep"><i>\d<\/i>/.test(html));
  check('the stablecoin option does not call the amount an exact dollar amount', !/exact dollar amount/.test(html) && /exact amount unique to your order/.test(html));
  const faq = words(await (await fetch(BASE + '/faq')).text());
  check('the FAQ says the stablecoin amount is up to 99 cents below the total', /up to 99 cents below the order total/.test(faq) && !/a few cents below/.test(faq));
  check('the FAQ says who can see a result, the order ID included', /Anyone who has the report ID or its link, or your order ID, and nobody else/.test(faq));
  check('the FAQ describes when an order joins an account', /Orders placed with its email address join it once the address is confirmed/.test(faq));

  // 4. the order page claims an email only when one was sent (guest-06, content-16)
  const g = new Jar();
  const guestNo = await placeOrder(g, [{ slug: 'semaglutide' }, { slug: 'bpc-157' }], { email: 'owner@example.org', allow_public: '1' });
  page = words(await g.text(`/order/${guestNo}?placed=1`));
  check('without SMTP the order page does not claim the ID was emailed', /Save your order ID/.test(page) && !/we also sent it to your email address/.test(page));
  check('the confirmation mail is stored, not sent', (await one("SELECT status FROM emails WHERE kind = 'placed' AND order_id = (SELECT id FROM orders WHERE order_no = ?)", guestNo)).status === 'stored');
  await lab(`require('./src/db').run("UPDATE emails SET status = 'sent' WHERE kind = 'placed' AND order_id = (SELECT id FROM orders WHERE order_no = ?)", ${q(guestNo)});`);
  check('once the mail went out, the note says so', /we also sent it to your email address/.test(words(await g.text(`/order/${guestNo}?placed=1`))));

  // 5. the carrier's tracking number is masked on the public order page (guest-01)
  await advance(guestNo, ['paid']);
  await advance(guestNo, ['in_transit'], { carrier: 'DHL', tracking: '3SABCD1234567' });
  html = await new Jar().text(`/order/${guestNo}`);
  check('the order page shows only the last 4 characters of the tracking number', !html.includes('3SABCD1234567') && !html.includes('3SABCD') && /Tracking …4567/.test(words(html)) && /tracking …4567/.test(words(html)));
  check('a guest order placed with an email address points to an account with that address', /Create a free account with the email address you gave for this order/.test(words(html)));

  // 6. attaching an order needs more than its ID (guest-01, content-01, sec-01)
  await advance(guestNo, ['received', 'in_analysis']);
  const rep1 = await issue(guestNo, 0, true);
  await issue(guestNo, 1, false);
  const stranger = new Jar();
  await signUp(stranger, 'stranger@example.net');
  res = await stranger.post('/account/orders/attach', { order: guestNo });
  let body = await res.text();
  check('a stranger cannot attach an order placed with another email address', res.status === 422 && (await owner(guestNo)) === 'null' && /joins only the account that uses the email address it was placed with/.test(body), `${res.status} ${await owner(guestNo)}`);
  check('the refusal says the order can still be followed with its order ID', /You can still follow it with its order ID/.test(body));
  await confirm('stranger@example.net');
  res = await stranger.post('/account/orders/attach', { order: guestNo });
  check('a confirmed address that differs from the order\'s does not help either', res.status === 422 && (await owner(guestNo)) === 'null');
  check('the stranger\'s account lists none of the order\'s reports', !(await stranger.text('/account/reports')).includes(rep1));
  const ownerJar = new Jar();
  res = await signUp(ownerJar, 'Owner@Example.org', { order: guestNo });
  check('the owner signing up with the order\'s address is told it joins once the address is confirmed', res.status === 303 && (await owner(guestNo)) === 'null' && /once that address is confirmed/.test(flashes(await ownerJar.text(loc(res)))));
  await confirm('owner@example.org');
  await ownerJar.get('/account');
  const ownerId = (await one('SELECT id FROM users WHERE email = ?', 'owner@example.org')).id;
  check('after confirming, the order placed with that address is in the owner\'s account', (await owner(guestNo)) === String(ownerId));
  res = await ownerJar.post('/account/orders/attach', { order: guestNo });
  check('attaching it again is a friendly no-op', res.status === 303 && (await owner(guestNo)) === String(ownerId));

  const quiet = new Jar();
  const noMailNo = await placeOrder(quiet, [{ slug: 'tirzepatide' }]);
  check('a guest order without an address offers an account', /Keep this order in an account/.test(words(await quiet.text(`/order/${noMailNo}`))));
  await advance(noMailNo, ['paid', 'in_transit', 'received', 'in_analysis']);
  await issue(noMailNo, 0, true);
  const late = new Jar();
  await signUp(late, 'late@example.test');
  res = await late.post('/account/orders/attach', { order: noMailNo });
  body = await res.text();
  check('an order without an address cannot be attached by ID once a report is published', res.status === 422 && (await owner(noMailNo)) === 'null' && /already has a published report/.test(body) && /You can still follow it with its order ID/.test(body), `${res.status}`);
  await late.post('/signout');
  res = await late.post('/signin', { email: 'late@example.test', password: 'a long enough password', order: noMailNo });
  check('sign-in with ?order= refuses it the same way and says why', res.status === 303 && (await owner(noMailNo)) === 'null' && /already has a published report/.test(flashes(await late.text(loc(res)))));
  check('its order page no longer offers to keep it in an account', !/Keep this order in an account/.test(words(await new Jar().text(`/order/${noMailNo}`))));
  const fresh = await placeOrder(new Jar(), [{ slug: 'semaglutide' }]);
  res = await late.post('/account/orders/attach', { order: fresh });
  check('an order without an address and without a report still joins by its ID', res.status === 303 && (await owner(fresh)) !== 'null');

  // 7. the example order belongs to nobody (acc-02, content-05)
  const ex = await one('SELECT order_no, email FROM orders WHERE is_demo = 1');
  const carla = new Jar();
  await signUp(carla, 'carla@example.test');
  res = await carla.post('/account/orders/attach', { order: ex.order_no });
  body = await res.text();
  check('the example order cannot be attached', res.status === 422 && (await owner(ex.order_no)) === 'null' && /The example order cannot be added to an account\./.test(body), `${res.status}`);
  check('a refused example order leaves the account empty', !(await carla.text('/account/orders')).includes(`href="/order/${ex.order_no}"`));
  const exJar = new Jar();
  res = await signUp(exJar, 'ex.visitor@example.test', { order: ex.order_no });
  check('sign-up with ?order=<example> creates the account but not the link', res.status === 303 && (await owner(ex.order_no)) === 'null' && /The example order cannot be added/.test(flashes(await exJar.text(loc(res)))));
  if (ex.email) {
    const same = new Jar();
    await signUp(same, ex.email);
    await confirm(ex.email);
    await same.get('/account');
    check('confirming the example order\'s address does not claim it either', (await owner(ex.order_no)) === 'null');
  }
  // an account that got the example order from an earlier version: marked, and never counted
  const carlaId = (await one('SELECT id FROM users WHERE email = ?', 'carla@example.test')).id;
  await lab(`require('./src/db').run('UPDATE orders SET user_id = ? WHERE is_demo = 1', ${carlaId});`);
  page = words(await carla.text('/account'));
  check('the overview leaves the example order out of every figure', /0 Active orders/.test(page) && /0 Signed reports/.test(page) && !/Your average turnaround/.test(page), page.slice(0, 300));
  check('an example order in a list carries the Example tag', /<i class="smp">Example<\/i>/.test(await carla.text('/account/orders')));

  // 8. a revoked report never looks ready (admin-04, acc-06)
  const ann = new Jar();
  await signUp(ann, 'ann@example.test');
  const annNo = await placeOrder(ann, [{ slug: 'semaglutide' }], { allow_public: '1' });
  await advance(annNo, ['paid', 'in_transit', 'received', 'in_analysis']);
  const annRep = await issue(annNo, 0, true);
  page = words(await ann.text('/account'));
  check('a same-day turnaround reads "< 1 working day", not "0.0 days"', /< 1 working day Your average turnaround/.test(page) && !/0\.0 ?days/.test(page), (page.match(/\S+ \S+ Your average turnaround/) || [''])[0]);
  check('the active report counts as a signed report', /1 Signed reports/.test(page));
  await lab(`require('./src/certs').revokeCertificate(${q(annRep)}, 'Wrong sample weight entered.');`);
  html = await ann.text(`/order/${annNo}`);
  page = words(html);
  check('the order page says the report was revoked and why', /This report was revoked/.test(page) && /Reason: Wrong sample weight entered\./.test(page) && !/entered\.\./.test(page));
  check('the order page shows no ready report, no result and no PASS chips', !/Your report is ready/.test(page) && !/class="big num"/.test(mainOf(html)) && !/class="rchip/.test(html) && !/% pure/.test(page));
  check('the order page no longer calls the revoked report listed publicly', !/flex:none">Listed publicly|margin-top:8px">Listed publicly/.test(html) && /class="sts fail"[^>]*>Revoked/.test(html));
  check('the order header says "Report revoked", not "Report ready"', /<span class="sts fail">Report revoked<\/span>/.test(html) && !/Report ready/.test(page));
  html = await ann.text('/account/reports');
  page = words(html);
  check('the account report card is labelled Revoked with the reason and no headline value', /class="sts fail">Revoked</.test(html) && /Revoked: Wrong sample weight entered\./.test(page) && !/99\.12/.test(page) && !/Withdrawn/.test(page));
  check('the Reports count in the menu matches the cards on the page', (html.match(/Reports<span>(\d+)<\/span>/) || [])[1] === String((html.match(/class="rcard/g) || []).length));
  html = await ann.text('/account/orders');
  check('the account order row says "Report revoked", not "Report ready"', /class="sts fail">Report revoked</.test(html) && !/Report ready/.test(html));
  check('the overview no longer counts the revoked report', /0 Signed reports/.test(words(await ann.text('/account'))));

  // 9. the breadcrumb of a customer's own order leads to the orders list (acc-08)
  check('"My orders" on one\'s own order page links to /account/orders', /<a href="\/account\/orders">My orders<\/a>/.test(await ann.text(`/order/${annNo}`)));

  // 10. deleting an account removes its account mails, also those to an earlier address (acc-03)
  const dora = new Jar();
  await signUp(dora, 'dora.old@example.test');
  await confirm('dora.old@example.test');
  await dora.post('/forgot', { email: 'dora.old@example.test' });
  const resetToken = tokenIn(await lastMail('dora.old@example.test', 'account_reset'), 'reset');
  await dora.post(`/reset/${resetToken}`, { password: 'a second long password' });
  await dora.post('/signin', { email: 'dora.old@example.test', password: 'a second long password' });
  await dora.post('/account/security/password', { current_password: 'a second long password', password: 'a third long password' });
  await dora.post('/account/details/email', { email: 'dora.new@example.test', current_password: 'a third long password' });
  await confirm('dora.new@example.test');
  await sleep(300);
  const before = await sql("SELECT kind FROM emails WHERE kind LIKE 'account%' AND to_addr LIKE 'dora.%'");
  check('the account mails to both addresses are in the outbox before the deletion', before.length >= 5, String(before.length));
  res = await dora.post('/account/delete', { current_password: 'a third long password', confirm: '1' });
  const after = await sql("SELECT to_addr, kind FROM emails WHERE kind LIKE 'account%' AND to_addr LIKE 'dora.%'");
  check('deleting the account removes its account mails, the earlier address included', res.status === 303 && after.length === 0, JSON.stringify(after));

  // 11. a database where the example order was attached is cleaned up on the next start (acc-02)
  server.kill();
  await sleep(400);
  server = start();
  await up();
  check('after a restart the example order belongs to no account again', (await owner(ex.order_no)) === 'null');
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
