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
  const lineIds = async (jar) => [...(await jar.text('/cart')).matchAll(/name="line" value="([^"]+)"/g)].map((m) => m[1]);
  let ids = await lineIds(j);
  check('the edit link of a cart line opens a form that replaces that line', (await j.text(`/test/bpc-157?edit=${ids[1]}`)).includes(`name="replace" value="${ids[1]}"`));
  await j.post('/cart/remove', { line: ids[0] });
  let res = await addToCart(j, 'bpc-157', [], { declared_amount: 'B-EDITED', replace: ids[1] });
  let cart = words(await j.text('/cart'));
  check('after the cart changed, the stale edit replaces its own sample and no other', cart.includes('C-5mg') && !cart.includes('B-5mg') && cart.includes('B-EDITED') && !cart.includes('A-5mg'), cart.slice(0, 300));
  await addToCart(j, 'bpc-157', [], { declared_amount: 'B-AGAIN', replace: ids[1] });
  cart = words(await j.text('/cart'));
  check('an edit of a line that still holds the same test replaces it', cart.includes('B-AGAIN') && !cart.includes('B-EDITED') && cart.includes('C-5mg'));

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

  // 12. cart lines are named by a stable id: several vials of one substance, stale tabs (guest-07, orders-n2)
  const vials = new Jar();
  for (const x of ['X1', 'X2', 'X3']) await addToCart(vials, 'bpc-157', [], { declared_amount: x, lot: `LOT-${x}` });
  ids = await lineIds(vials);
  check('every cart line carries its own id', ids.length === 3 && new Set(ids).size === 3 && ids.every((x) => /^[A-Za-z0-9_-]{8,16}$/.test(x)), JSON.stringify(ids));
  let form = await vials.text(`/test/bpc-157?edit=${ids[1]}`);
  check('the edit form of the second vial is filled with that vial', form.includes(`name="replace" value="${ids[1]}"`) && form.includes('value="X2"') && form.includes('value="LOT-X2"'));
  await vials.post('/cart/remove', { line: ids[0] });                                  // another tab removes the first vial
  res = await addToCart(vials, 'bpc-157', [], { declared_amount: 'X2-EDITED', lot: 'LOT-X2', replace: ids[1] });
  html = await vials.text(loc(res));
  cart = words(html);
  check('a stale edit form changes the vial it was opened for, not the one now in its position', /X2-EDITED · Lot LOT-X2/.test(cart) && /Declared X3 · Lot LOT-X3/.test(cart) && !/Declared X2 ·/.test(cart) && !cart.includes('X1') && /BPC-157 updated\./.test(flashes(html)), cart.slice(0, 300));
  check('the edited vial keeps its id', JSON.stringify(await lineIds(vials)) === JSON.stringify([ids[1], ids[2]]));
  res = await addToCart(vials, 'bpc-157', [], { declared_amount: 'X1-AGAIN', replace: ids[0] });   // editing the removed vial
  html = await vials.text(loc(res));
  check('an edit of a vial that was removed adds it again and says why', /X1-AGAIN/.test(words(html)) && (await lineIds(vials)).length === 3 && /the sample you were editing is no longer in it/.test(flashes(html)), flashes(html));
  const tabs = new Jar();
  await addToCart(tabs, 'semaglutide', [], { declared_amount: 'A-1' });
  await addToCart(tabs, 'bpc-157', [], { declared_amount: 'B-1' });
  await addToCart(tabs, 'tirzepatide', [], { declared_amount: 'C-1' });
  const stale = await tabs.text('/cart');                                               // the second tab, kept open
  const rmIds = [...stale.matchAll(/name="line" value="([^"]+)"/g)].map((m) => m[1]);
  check('each Remove button names its line, not a position', /<input type="hidden" name="line" value="[^"]+"><button class="rm" type="submit" aria-label="Remove sample 2, BPC-157">/.test(stale) && !/name="index"/.test(stale));
  await tabs.post('/cart/remove', { line: rmIds[0] });
  await tabs.post('/cart/remove', { line: rmIds[1] });                                  // "Remove sample 2, BPC-157" in the stale tab
  cart = words(await tabs.text('/cart'));
  check('Remove in an out-of-date tab removes the sample it was shown for', cart.includes('C-1') && !cart.includes('B-1') && !cart.includes('A-1'), cart.slice(0, 200));
  res = await tabs.post('/cart/remove', { line: rmIds[1] });
  html = await tabs.text(loc(res));
  check('removing a sample that is already gone removes nothing and says the order changed', words(html).includes('C-1') && /Your order had changed in the meantime and that sample is no longer in it/.test(flashes(html)));
  res = await tabs.post('/cart/remove', { index: '0' });                                // a form from before line ids
  check('a position alone removes nothing', words(await tabs.text(loc(res))).includes('C-1'));
  const legacy = new Jar();
  await addToCart(legacy, 'semaglutide', [], { declared_amount: 'OLD-1' });
  await addToCart(legacy, 'bpc-157', [], { declared_amount: 'OLD-2' });
  await lab(`const { all, run } = require('./src/db');
    for (const r of all('SELECT id, data FROM sessions')) { const d = JSON.parse(r.data); if (!Array.isArray(d.cart) || !d.cart.some((x) => x.amt === 'OLD-1')) continue;
      d.cart.forEach((x) => { x.id = undefined; }); run('UPDATE sessions SET data = ? WHERE id = ?', JSON.stringify(d), r.id); }`);
  const oldIds = await lineIds(legacy);
  check('a cart from before line ids gets ids, and they stay the same', oldIds.length === 2 && JSON.stringify(await lineIds(legacy)) === JSON.stringify(oldIds));
  await legacy.post('/cart/remove', { line: oldIds[0] });
  cart = words(await legacy.text('/cart'));
  check('and its lines can be removed by id', cart.includes('OLD-2') && !cart.includes('OLD-1'));

  // 13. a revoked report: an email, a history entry, a void last step (rv-design-08, rv-design-09, orders-n4)
  const adm = new Jar();
  await adm.get('/admin/login');
  await adm.post('/admin/login', { email: ENV.ADMIN_EMAIL, password: ENV.ADMIN_PASSWORD });
  const csrf = ((await adm.text('/admin')).match(/name="_csrf" value="([^"]+)"/) || [])[1] || '';
  const aflash = (h) => ((h.match(/class="aflash [a-z]+"[^>]*><div><span>([^<]*)<\/span>/) || [])[1] || '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const rev = new Jar();
  const revNo = await placeOrder(rev, [{ slug: 'semaglutide' }], { email: 'revoked@example.test' });
  await advance(revNo, ['paid', 'in_transit', 'received', 'in_analysis']);
  const revRep = await issue(revNo, 0);
  html = await rev.text(`/order/${revNo}`);
  check('before the revocation the last step is the current, finished one', /<div class="sp cur"[^>]*>/.test(html) && /finished the same day|finished in \d+ days?/.test(words(html)));
  res = await adm.post(`/admin/certificates/${revRep}/revoke`, { _csrf: csrf, reason: 'Wrong sample weight entered.' });
  check('the revoke flash says the email was stored, as for the status emails', aflash(await adm.text(loc(res))) === `Report ${revRep} is revoked. The public page now shows the revocation and its reason. The email was stored in the outbox only, because SMTP is not configured.`, aflash(await adm.text(loc(res))));
  const revMail = await one("SELECT subject, body_text, html, status, order_id FROM emails WHERE kind = 'report_revoked' AND to_addr = 'revoked@example.test'");
  check('the customer gets a "report revoked" email in the outbox', !!revMail && revMail.subject === `${revNo}: report ${revRep} was revoked` && revMail.status === 'stored' && revMail.order_id === (await one('SELECT id FROM orders WHERE order_no = ?', revNo)).id);
  check('it gives the reason, says the report must not be relied on and links the report and the order', !!revMail && revMail.body_text.includes('Reason: Wrong sample weight entered.') && !revMail.body_text.includes('entered..') && revMail.body_text.includes('must not be relied on')
    && revMail.body_text.includes(`${BASE}/verify/${revRep}`) && revMail.body_text.includes(`${BASE}/order/${revNo}`) && revMail.html.includes(`href="${BASE}/verify/${revRep}"`));
  check('it uses the layout and the ink button of the order emails', !!revMail && revMail.html.includes('border-top:3px solid #0d0f0e') && revMail.html.includes('background:#f4f5f2') && /<a href="[^"]+" style="display:inline-block;background:#0d0f0e;color:#ffffff/.test(revMail.html));
  html = await rev.text(`/order/${revNo}`);
  page = words(html);
  const histText = (page.match(/Order history (.*)$/) || ['', ''])[1];
  check('the order history records the revocation first, with the report ID and the reason', /^Report revoked \S+ Reason: Wrong sample weight entered\. /.test(histText) && histText.indexOf(revRep) < histText.indexOf('Report issued and signed'), histText.slice(0, 160));
  const lastStep = (html.match(/<div class="sp [a-z]*"[^>]*><i>(?:(?!<div)[\s\S])*?<\/i>Report<small>[^<]*<\/small><\/div>/) || [''])[0];
  check('the last step is void: no green current step, no check icon, captioned "Revoked"', /^<div class="sp void"/.test(lastStep) && !/class="sp cur"/.test(html) && lastStep.includes('m14.5 12.5-5 5') && !lastStep.includes('m9 15 2 2 4-4') && lastStep.includes('aria-current="step"') && /<small>Revoked<\/small>/.test(lastStep), lastStep.slice(0, 120));
  check('the header no longer says the order finished', !/finished (the same day|in \d+ day)/.test(page) && /Placed .* · 1 sample/.test(page));
  const noMail = new Jar();
  const quietNo = await placeOrder(noMail, [{ slug: 'semaglutide' }, { slug: 'bpc-157' }]);
  await advance(quietNo, ['paid', 'in_transit', 'received', 'in_analysis']);
  const q1 = await issue(quietNo, 0); await issue(quietNo, 1);
  res = await adm.post(`/admin/certificates/${q1}/revoke`, { _csrf: csrf, reason: 'Vial mix-up' });
  check('an order without an address gets no email, and the flash says so', aflash(await adm.text(loc(res))).endsWith('The order has no email address, so nobody was emailed.') && !(await one("SELECT 1 AS x FROM emails WHERE kind = 'report_revoked' AND order_id = (SELECT id FROM orders WHERE order_no = ?)", quietNo)));
  html = await noMail.text(`/order/${quietNo}`);
  check('one revoked report of two: the last step is void and says "1 of 2 revoked"', /<div class="sp void"[^>]*><i>[\s\S]*?<\/i>Report<small>1 of 2 revoked<\/small>/.test(html));
  const replacement = await issue(revNo, 0);
  html = await rev.text(`/order/${revNo}`);
  check('after a replacement report the history says so and the step is no longer void', /Replacement report issued and signed/.test(words(html)) && words(html).includes(replacement) && /<div class="sp cur"[^>]*><i>[\s\S]*?<\/i>Report</.test(html) && !/class="sp void"/.test(html));
  // reg-4: a report revoked before the order completes is not listed as issued at completion, and its replacement
  // is named once
  const early = new Jar();
  const earlyNo = await placeOrder(early, [{ slug: 'semaglutide' }, { slug: 'bpc-157' }]);
  await advance(earlyNo, ['paid', 'in_transit', 'received', 'in_analysis']);
  const e1 = await issue(earlyNo, 0);
  await adm.post(`/admin/certificates/${e1}/revoke`, { _csrf: csrf, reason: 'Vial mix-up at intake' });
  const e1b = await issue(earlyNo, 0), e2 = await issue(earlyNo, 1);
  html = await early.text(`/order/${earlyNo}`);
  const entries = [...html.matchAll(/<div class="tl"><i><\/i><div>([\s\S]*?)<\/div><small>/g)].map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
  const done = entries.find((t) => t.startsWith('Report issued and signed')) || '';
  check('reg-4: the completion entry lists only the reports valid at completion', (await one('SELECT status FROM orders WHERE order_no = ?', earlyNo)).status === 'certificate_issued'
    && done === `Report issued and signed ${e1b}, ${e2}`, JSON.stringify(entries));
  check('reg-4: the revoked report appears only in its own entry, and no report is listed twice', entries.filter((t) => t.includes(e1)).length === 1 && entries.some((t) => t.startsWith(`Report revoked ${e1}`))
    && entries.filter((t) => t.includes(e1b)).length === 1 && !entries.some((t) => t.startsWith('Replacement report issued and signed')), JSON.stringify(entries));

  // 14. a cancelled or refunded order marks only what happened (rv-design-12)
  const stepsOf = (h) => [...h.matchAll(/<div class="sp ([a-z]*)"[^>]*><i>[\s\S]*?<\/i>([^<]*)<small>([^<]*)<\/small>/g)].map((m) => `${m[2]}:${m[1] || '-'}:${m[3]}`);
  const cancelNo = await placeOrder(new Jar(), [{ slug: 'bpc-157' }]);
  await adm.post(`/admin/orders/${cancelNo}/status`, { _csrf: csrf, status: 'cancelled' });
  let steps = stepsOf(await new Jar().text(`/order/${cancelNo}`));
  check('a cancelled unpaid order shows no step as done and no payment date', steps[0] === 'Payment:end:Cancelled' && steps.slice(1).every((x) => /:-:/.test(x)), JSON.stringify(steps));
  const refundNo = await placeOrder(new Jar(), [{ slug: 'tirzepatide' }]);
  await advance(refundNo, ['paid', 'received']);
  await adm.post(`/admin/orders/${refundNo}/status`, { _csrf: csrf, status: 'refunded' });
  steps = stepsOf(await new Jar().text(`/order/${refundNo}`));
  check('a refunded order marks the steps that happened and says "Refunded" where it stopped', /^Payment:done:\d/.test(steps[0]) && /^Confirmed:done:\d/.test(steps[1]) && steps[2].startsWith('In transit:-:') && /^Received:done:\d/.test(steps[3]) && steps[4] === 'In analysis:end:Refunded' && steps.slice(5).every((x) => /:-:/.test(x)), JSON.stringify(steps));

  // 15. the sign-in and sign-up pages promise only what will happen to the order (orders-n3)
  const noteOf = async (u, jar = new Jar()) => (((await jar.text(u)).match(/<div class="note">[\s\S]*?<span>([\s\S]*?)<\/span><\/div>/) || [])[1] || '').replace(/<[^>]+>/g, '');
  let note = await noteOf(`/signin?order=${ex.order_no}`);
  check('the example order is not promised to an account', /cannot be added to an account/.test(note) && !/joins your account/.test(note), note);
  note = await noteOf(`/signup?order=${noMailNo}`);
  check('nor is an order without an address that has a published report; it can still be followed by ID', /already has a published report/.test(note) && /You can still follow it with its order ID/.test(note) && !/joins your account/.test(note), note);
  const openNo = await placeOrder(new Jar(), [{ slug: 'semaglutide' }]);
  check('an order without an address and without a report joins when you sign in or sign up', (await noteOf(`/signin?order=${openNo}`)) === `Order ${openNo} joins your account when you sign in.` && (await noteOf(`/signup?order=${openNo}`)) === `Order ${openNo} joins your account when you create it.`);
  const mailNo = await placeOrder(new Jar(), [{ slug: 'semaglutide' }], { email: 'later@example.test' });
  check('an order with an address joins once that address is confirmed', (await noteOf(`/signup?order=${mailNo}`)) === `Order ${mailNo} joins your account once the email address it was placed with is confirmed for this account.`);
  check('an order already in an account is not promised either', /already saved in an account/.test(await noteOf(`/signin?order=${annNo}`)));
  const prober = new Jar();
  check('an unknown order ID is named as unknown', /^No order matches ORD-2222Z\./.test(await noteOf('/signin?order=ORD-2222Z', prober)));
  for (let i = 0; i < 40; i++) await prober.get(`/signin?order=ORD-${String(i).padStart(2, '2').replace(/[01]/g, '3')}ZZZ`);
  note = await noteOf(`/signin?order=${openNo}`, prober);
  check('looking IDs up on the sign-in page counts against the order lookup limit', /^Whether order .* is checked when you sign in/.test(note) && !/joins your account/.test(note) && (await prober.get(`/order/${openNo}`)).status === 429, note);

  // 16. account emails share the layout and the ink button of the order emails (rv-design-06)
  await signUp(new Jar(), 'layout@example.test');
  const verify = await lastMail('layout@example.test', 'account_verify');
  const acctHtml = verify ? (await one("SELECT html FROM emails WHERE kind = 'account_verify' AND to_addr = 'layout@example.test'")).html : '';
  check('the confirm-email message uses the paper background, the ink top rule and the logo mark', acctHtml.includes('background:#f4f5f2') && acctHtml.includes('border-top:3px solid #0d0f0e') && acctHtml.includes('&#10003;</span>&nbsp; Vialidated'));
  check('its button is ink with a white label, not the green that fails contrast', /<a href="[^"]+\/account\/confirm\/[^"]+" style="display:inline-block;background:#0d0f0e;color:#ffffff/.test(acctHtml) && !/background:#3d8957;color:#ffffff;text-decoration:none/.test(acctHtml));
  check('the account mail keeps its fallback link and the company line', acctHtml.includes('If the button does not work, copy this address into your browser') && verify.body_text.trimEnd().endsWith('--\nVialidated · Company details coming soon'));

  // 17. "Place order" is sent once (leftover-place-order), and the example-order flash names a real button (rv-j-07)
  const co = new Jar();
  await addToCart(co, 'semaglutide');
  html = await co.text('/checkout');
  check('the checkout form is guarded and the button has a busy label', /<form class="co" method="post" action="\/checkout" novalidate data-submit-once>/.test(html) && /<button class="btn lime block" type="submit" data-busy="Placing order…">Place order/.test(html));
  const siteJs = await (await fetch(`${BASE}/static/js/site.js`)).text();
  check('site.js disables the button on submit and lets the plain form post through', /form\[data-submit-once\]/.test(siteJs) && /b\.disabled = true/.test(siteJs) && /if \(form\._sent\) \{ e\.preventDefault\(\); return; \}/.test(siteJs) && /pageshow/.test(siteJs));
  res = await adm.post('/admin/samples/purge', { _csrf: csrf });
  res = await adm.post('/admin/samples/example-order', { _csrf: csrf });
  const exFlash = aflash(await adm.text(loc(res)));
  check('the example-order flash names the dashboard button', /^Example order ORD-[A-Z0-9]{5} added, with sample report VD-[A-Z0-9-]+\. “Remove” under Sample reports on the dashboard deletes it again\.$/.test(exFlash) && !/Purge sample reports/.test(exFlash), exFlash);

  // 18. long unbroken sample details wrap inside the cart, checkout and order cards (rv-j-05, orders-n9)
  const { createRequire } = await import('node:module');
  let playwright = null;
  try { playwright = createRequire(import.meta.url)('playwright'); } catch { /* optional */ }
  if (!playwright) results.push('  skip  long sample details in a browser (Playwright is not installed)');
  else {
    const browser = await playwright.chromium.launch();
    try {
      for (const width of [320, 390, 1440]) {
        const ctx = await browser.newContext({ viewport: { width, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `10.2.9.${width % 250}` } });
        const pg = await ctx.newPage();
        await pg.goto(`${BASE}/test/bpc-157`);
        await pg.fill('input[name="declared_amount"]', 'A'.repeat(40));
        await pg.fill('input[name="lot"]', 'L'.repeat(40));
        await pg.fill('input[name="manufacturer"]', 'www.some-very-long-supplier-domain-name-example-peptides.com');
        await pg.click('form[data-test-form] button[type="submit"]');
        await pg.waitForURL(/\/cart$/);
        const fits = () => pg.evaluate(() => {
          const out = [];
          for (const card of document.querySelectorAll('.card2, .sum')) {
            const edge = card.getBoundingClientRect().right;
            for (const el of card.querySelectorAll('.oline b, .oline small, .srow span')) if (el.getBoundingClientRect().right > edge + 1) out.push(el.textContent.slice(0, 20));
          }
          return { scroll: document.documentElement.scrollWidth - window.innerWidth, out };
        });
        const seen = { cart: await fits() };
        await pg.goto(`${BASE}/checkout`);
        seen.checkout = await fits();
        await pg.click('label.agree:has(input[name="confirm"])');
        await pg.click('aside.sum button[type="submit"]');
        await pg.waitForURL(/\/order\/ORD-/);
        seen.order = await fits();
        check(`at ${width} px long sample details stay inside their cards on cart, checkout and order page`, Object.values(seen).every((v) => v.scroll <= 0 && !v.out.length), JSON.stringify(seen));
        await ctx.close();
      }
    } finally { await browser.close(); }
  }

  // 19. the error summary of the checkout (f4-2), the edit note of a test page (f4-5), and a revocation, a replacement
  // and a correction as the customer sees them (f4-17, f4-6, f4-10)
  const refusedCo = new Jar();
  await addToCart(refusedCo, 'bpc-157');
  res = await refusedCo.post('/checkout', { email: 'not an email', method: 'crypto:USDT' });
  html = await res.text();
  check('f4-2: a refused checkout lists each problem as a link to its field, in a summary that can take focus', res.status === 422 && html.includes('<div class="note warn" role="alert" id="co-errors" tabindex="-1" data-errsum>')
    && html.includes('<li><a href="#co-email">That email address does not look right.') && html.includes('<li><a href="#co-confirm">Confirm the declaration to continue.</a></li>') && html.includes('id="co-email" name="email"') && html.includes('id="co-confirm" name="confirm"'));
  const ed = new Jar();
  await addToCart(ed, 'bpc-157', [], { declared_amount: 'E-10mg', lot: 'LOT-E' });
  const editHref = ((await ed.text('/cart')).match(/href="(\/test\/bpc-157\?edit=[^"]+)">Edit</) || [])[1] || '';
  check('f4-5: "Edit" in the order opens the test page at its order panel', /^\/test\/bpc-157\?edit=[A-Za-z0-9_-]+#buy$/.test(editHref), editHref);
  html = await ed.text(editHref.replace(/#.*/, ''));
  check('f4-5: the order panel says which sample is being edited and offers a way back', html.includes('<aside class="buy" id="buy">') && /<div class="note editnote">[\s\S]*?<a href="\/cart">Cancel<\/a><\/span><\/div>/.test(html)
    && words(html).includes('Editing a sample in your order: BPC-157, declared E-10mg, lot LOT-E. Your changes replace this sample. Cancel'), words(html).slice(0, 300));
  check('f4-5: a test page opened to add a sample has no such note', !(await ed.text('/test/bpc-157')).includes('editnote'));

  async function editorSave(key, fields = {}) {
    const fd = new FormData();
    fd.append('key', key); fd.append('rows_sent', '1');
    const rows = fields.rows || [['Identity', 'LC-MS', 'BPC-157, 1419.5 Da', 'Matches', 'PASS'], ['Content', 'HPLC-UV', '10.14 mg', '9.0 to 11.0 mg', 'PASS']];
    for (const x of rows) { fd.append('row_test[]', x[0]); fd.append('row_method[]', x[1]); fd.append('row_result[]', x[2]); fd.append('row_spec[]', x[3]); fd.append('row_outcome[]', x[4]); }
    for (const [k, v] of Object.entries({ title: 'BPC-157 10 mg', analyst: 'A. Analyst', action: 'publish', ...fields })) if (k !== 'rows' && v !== null) fd.append(k, v);
    const r = await fetch(`${BASE}/admin/certificates/save?_csrf=${encodeURIComponent(csrf)}`, { method: 'POST', headers: { cookie: adm.header(), origin: BASE, 'x-forwarded-for': adm.ip }, body: fd, redirect: 'manual' });
    adm.store(r); return r;
  }
  async function editorPublish(key, fields = {}) {
    const r = await editorSave(key, fields);
    const stamp = ((await adm.text(loc(r))).match(/name="stamp" value="([^"]+)"/) || [])[1] || '';
    const done = await adm.post('/admin/certificates/issue', { _csrf: csrf, key, stamp });
    return { id: (loc(done).match(/certificates\/([A-Z0-9-]+)/) || [])[1] || '', flash: aflash(await adm.text(loc(done))) };
  }
  async function writeReport(sampleId) {
    await adm.post('/admin/certificates/new', { _csrf: csrf, sample: String(sampleId) });
    const key = ((await adm.text(`/admin/certificates/new?sample=${sampleId}`)).match(/name="key" value="([^"]+)"/) || [])[1] || '';
    return editorPublish(key, { email_customer: '1' });
  }
  const fix = new Jar();
  const fixNo = await placeOrder(fix, [{ slug: 'bpc-157' }], { email: 'fix4@example.test' });
  await advance(fixNo, ['paid', 'in_transit', 'received', 'in_analysis']);
  const fixSample = (await one('SELECT s.id FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE o.order_no = ?', fixNo)).id;
  const firstRep = await writeReport(fixSample);
  await adm.post(`/admin/certificates/${firstRep.id}/revoke`, { _csrf: csrf, reason: 'Sample mix-up at intake' });
  html = await fix.text(`/order/${fixNo}`);
  check('f4-17: while its only report is revoked, the order page offers no share card', /^VD-/.test(firstRep.id) && /This report was revoked/.test(html) && !/id="links"/.test(html) && !words(html).includes('can check that the report is genuine'), firstRep.flash);
  const revokedMail = await lastMail('fix4@example.test', 'report_revoked');
  check('f4-17: it says what happens next, as the revocation email does', words(html).includes('If a new report is issued for this sample, it appears on this page. If you have a question about the revocation, contact us')
    && html.includes(`<a href="/contact?order=${fixNo}">contact us</a>`) && !!revokedMail && revokedMail.body_text.includes('If a new report is issued for this sample, it appears on your order page.'));
  const second = await writeReport(fixSample);
  const ready = await one("SELECT subject, body_text, html FROM emails WHERE to_addr = 'fix4@example.test' AND kind = 'report_ready' ORDER BY id DESC LIMIT 1");
  check('f4-6: the replacement email says which revoked report it replaces', !!ready && ready.subject === `${fixNo}: the replacement report for BPC-157 is ready` && ready.body_text.startsWith('A replacement test report is ready')
    && ready.body_text.includes(`It replaces report ${firstRep.id}, which was revoked and must not be relied on.`) && ready.html.includes('>Replaces</td>') && ready.html.includes(`${firstRep.id}</span> (revoked)`), ready ? ready.body_text.slice(0, 400) : 'no email');
  check('f4-6: a one-sample order is not promised reports for other samples', !!ready && !/other samples? of this order/.test(ready.body_text));
  html = await fix.text(`/order/${fixNo}`);
  check('f4-17: with the replacement published the share card is back, with the valid report only', /id="links"/.test(html) && html.includes(`data-copy="${BASE}/verify/${second.id}"`) && !html.includes(`data-copy="${BASE}/verify/${firstRep.id}"`) && /<h3>Share this result<\/h3>/.test(html));
  // two samples: the first report says that the other one follows; once all are in, nothing more is promised
  const pair = new Jar();
  const pairNo = await placeOrder(pair, [{ slug: 'bpc-157' }, { slug: 'semaglutide' }], { email: 'pair4@example.test' });
  await advance(pairNo, ['paid', 'in_transit', 'received', 'in_analysis']);
  const pairIds = (await sql('SELECT s.id FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE o.order_no = ? ORDER BY s.id', pairNo)).map((x) => x.id);
  const p1 = await writeReport(pairIds[0]);
  const pairMail = await lastMail('pair4@example.test', 'report_ready');
  check('f4-6: with a second sample still open, the first report says the other one follows', /^VD-/.test(p1.id) && !!pairMail && pairMail.body_text.includes('The report for the other sample of this order follows when it is completed.') && !pairMail.body_text.includes('replaces'));
  // the correction
  const reviseHtml = await adm.text(`/admin/certificates/${second.id}/revise`);
  check('f4-10: a correction is set to email the customer unless the laboratory unticks it', /<input type="checkbox" name="email_customer" value="1"[^>]*checked/.test(reviseHtml), (reviseHtml.match(/<input[^>]*name="email_customer"[^>]*>/) || [''])[0]);
  const corr = await editorPublish(`revise-${second.id}`, { email_customer: '1', change_note: 'Content re-integrated: 10.24 mg, not 10.14 mg', rows: [['Identity', 'LC-MS', 'BPC-157, 1419.5 Da', 'Matches', 'PASS'], ['Content', 'HPLC-UV', '10.24 mg', '9.0 to 11.0 mg', 'PASS']] });
  const corrMail = await one("SELECT subject, body_text FROM emails WHERE to_addr = 'fix4@example.test' AND kind = 'report_revised' ORDER BY id DESC LIMIT 1");
  check('f4-10: the customer is emailed about the correction, with its note, and the flash says so', !!corrMail && corrMail.subject === `${fixNo}: report ${second.id} was corrected` && corrMail.body_text.includes('Correction: Content re-integrated: 10.24 mg, not 10.14 mg')
    && corr.flash === `Revision 2 of ${second.id} is signed and published. The email was stored in the outbox only, because SMTP is not configured.`, corr.flash);
  html = await fix.text(`/order/${fixNo}`);
  const fixHist = () => [...html.matchAll(/<div class="tl"><i><\/i><div>([\s\S]*?)<\/div><small>/g)].map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
  check('f4-10: the order history lists the correction first, with its revision, the report ID and the note', fixHist()[0] === `Report corrected (revision 2) ${second.id} Correction: Content re-integrated: 10.24 mg, not 10.14 mg.`
    && fixHist().filter((t) => t.startsWith('Report corrected')).length === 1, JSON.stringify(fixHist().slice(0, 3)));
  await adm.get(`/admin/certificates/${second.id}/revise`);
  const untold = await editorPublish(`revise-${second.id}`, { email_customer: null, change_note: 'Method named in full', rows: [['Identity', 'LC-MS', 'BPC-157, 1419.5 Da', 'Matches', 'PASS'], ['Content', 'HPLC-UV at 220 nm', '10.24 mg', '9.0 to 11.0 mg', 'PASS']] });
  check('f4-10: an unticked correction sends nothing, and the flash says the customer was not emailed', untold.flash === `Revision 3 of ${second.id} is signed and published. The customer was not emailed; the correction is listed on their order page.`
    && (await sql("SELECT id FROM emails WHERE to_addr = 'fix4@example.test' AND kind = 'report_revised'")).length === 1, untold.flash);
  html = await fix.text(`/order/${fixNo}`);
  check('f4-10: each correction has its own history entry', fixHist()[0] === `Report corrected (revision 3) ${second.id} Correction: Method named in full.` && fixHist()[1].startsWith('Report corrected (revision 2)'), JSON.stringify(fixHist().slice(0, 3)));
  // final: the completion email names the revoked report that a sample's new report replaces, also when that new
  // report is the one that completes the order
  {
    const r = JSON.parse(await lab(`const { get } = require('./src/db'); const o = require('./src/orders'); const c = require('./src/certs'); const m = require('./src/mail');
      const test = get("SELECT * FROM tests WHERE slug = 'bpc-157'");
      const line = { test, addons: [], declared_amount: '10 mg', lot: '', manufacturer: '', line_cents: test.price_cents };
      const ord = o.createOrder({ email: 'final@example.test', notes: '', subtotal: 2 * test.price_cents, pay: { method: 'crypto', asset: 'USDT', amount: (2 * test.price_cents / 100 - 0.37).toFixed(2), address: 'T-test', network: 'TRC-20' }, lines: [line, line] });
      for (const st of ['paid', 'received', 'analysis_complete']) o.applyStatus(ord.id, st, { actor: 'test' });
      const [a, b] = o.samplesOf(ord.id);
      const input = { hplc_purity_pct: 99.3, peaks: [{ rt: 8.2, area_pct: 99.3, name: 'BPC-157' }] };
      const first = c.issueCertificate({ sampleId: a.id, input }); c.revokeCertificate(first, 'Sample mix-up at intake');
      c.issueCertificate({ sampleId: b.id, input }); const again = c.issueCertificate({ sampleId: a.id, input });
      const mail = m.buildOrderEmail(get('SELECT * FROM orders WHERE id = ?', ord.id), 'certificate_issued');
      console.log(JSON.stringify({ first, again, text: mail.text, html: mail.html }));`));
    check('final: the completion email says which revoked report a new report replaces', /^VD-/.test(r.first) && r.text.includes(`BPC-157 (replaces revoked report ${r.first}): `) && r.text.split('replaces revoked report').length === 2 && r.html.includes(`replaces revoked report ${r.first}`), r.text.slice(0, 500));
  }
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
