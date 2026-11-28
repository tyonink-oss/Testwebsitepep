// End-to-end checks against a throw-away instance: `npm test`.
// Starts the server with its own data directory, walks the public flow over HTTP, plays the laboratory's
// part through the same modules the admin uses, and verifies signatures and QR codes independently.
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const jsQR = require('jsqr');
const { PNG } = require('pngjs');
const { SMTPServer } = require('smtp-server');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Two ports the operating system reports as free, so a run never collides with a server that is already up.
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.unref(); s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const PORT = await freePort();
const SMTP_PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(path.join(tmpdir(), 'lab-test-'));
const ENV = {
  ...process.env, PORT: String(PORT), DATA_DIR: DATA, BASE_URL: BASE, NODE_ENV: 'test',
  ADMIN_EMAIL: 'admin@example.test', ADMIN_PASSWORD: 'test-password-123', SEED_PLACEHOLDER_WALLETS: 'true',
  SMTP_HOST: '127.0.0.1', SMTP_PORT: String(SMTP_PORT), MAIL_FROM: 'Lab <lab@example.test>', DOMAIN: '',
};

let passed = 0, failed = 0;
const results = [];
function check(name, cond, detail = '') {
  if (cond) { passed++; results.push(`  ok    ${name}`); } else { failed++; results.push(`  FAIL  ${name}${detail ? '  ->  ' + detail : ''}`); }
}

// ---- helpers ------------------------------------------------------------------------------
class Jar {                                        // minimal cookie jar for one visitor
  constructor() { this.cookies = new Map(); }
  header() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) { for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.cookies.set(kv.slice(0, i), kv.slice(i + 1)); } }
  async get(url) { const res = await fetch(BASE + url, { headers: { cookie: this.header() }, redirect: 'manual' }); this.store(res); return res; }
  async post(url, form) {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(form)) (Array.isArray(v) ? v : [v]).forEach((x) => body.append(k, x));
    const res = await fetch(BASE + url, { method: 'POST', headers: { cookie: this.header(), 'content-type': 'application/x-www-form-urlencoded', origin: BASE }, body, redirect: 'manual' });
    this.store(res); return res;
  }
}
// Runs a snippet inside the app's own modules, against the test data directory (the laboratory's side of the flow).
function lab(code) {
  // async on purpose: the child may send mail to the SMTP sink that lives in this process
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', `(async () => { ${code} })().catch((e) => { console.error(e); process.exit(1); });`], { cwd: ROOT, env: ENV });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.on('close', (status) => (status === 0 ? resolve(out.trim()) : reject(new Error('lab step failed: ' + err))));
  });
}
function decodeQr(pngBuffer) {
  const png = PNG.sync.read(pngBuffer);
  const hit = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
  return hit ? hit.data : null;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- SMTP sink ----------------------------------------------------------------------------
const inbox = [];
const smtp = new SMTPServer({
  authOptional: true, disabledCommands: ['STARTTLS', 'AUTH'], logger: false,
  onData(stream, session, cb) { let raw = ''; stream.on('data', (d) => { raw += d; }); stream.on('end', () => { inbox.push({ to: session.envelope.rcptTo.map((r) => r.address), raw }); cb(); }); },
});
await new Promise((r) => smtp.listen(SMTP_PORT, '127.0.0.1', r));

// ---- start the app ------------------------------------------------------------------------
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: ROOT, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
server.stdout.on('data', (d) => { log += d; }); server.stderr.on('data', (d) => { log += d; });
for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch { /* not up yet */ } await sleep(250); }

try {
  // 1. public pages
  // the certificate prefix is a setting; every ID below is built from it
  const PREFIX = await lab(`console.log(require('./src/db').setting('cert_prefix') || require('./src/config').CERT_PREFIX);`);
  const DEMO = `${PREFIX}-DEMO-2025`;
  for (const u of ['/', '/tests', '/tests/glp-1', '/tests?q=reta', '/tests?type=blend&sort=price-asc', '/test/retatrutide', '/test/blind-peptide-screening', '/test/trestolone-enanthate', '/cart', '/checkout', '/track', '/results', '/results?q=reta', '/verify', '/method', '/send-sample', '/about', '/faq', '/terms', '/privacy', '/contact', '/sitemap.xml', '/robots.txt', '/verify/public-key.pem']) {
    const r = await fetch(BASE + u);
    check(`GET ${u} is 200`, r.status === 200, String(r.status));
  }
  check('unknown page is 404', (await fetch(BASE + '/no-such-page')).status === 404);
  const home = await (await fetch(BASE + '/')).text();
  check('no placeholder text on the home page', !/lorem ipsum/i.test(home));
  check('first boot seeded the catalog', /89/.test(home));
  check('home page carries no example figures from the mockups', !/ORD-7K2QF|444\.61|1,284|VD-4F7K2Q|VD26-/.test(home));
  check('home page shows a real public report and marks a sample record as a sample', home.includes(`/verify/${DEMO}`) && home.includes('SAMPLE REPORT'));
  check('home page finder searches the catalog', /<form class="finder"[^>]*action="\/tests"/.test(home) && /name="q"/.test(home));
  const catalog = await (await fetch(BASE + '/tests')).text();
  check('catalog lists every test in one list', (catalog.match(/<a class="row"/g) || []).length === 89, String((catalog.match(/<a class="row"/g) || []).length));
  const found = await (await fetch(BASE + '/tests?q=reta')).text();
  check('catalog search works on the server', found.includes('/test/retatrutide') && !found.includes('/test/tirzepatide"'));
  const none = await (await fetch(BASE + '/tests?q=zzzzzz')).text();
  check('a search without matches explains itself and points to blind screenings', none.includes('No test matches') && none.includes('/tests/blind-screening'));
  const testPage = await (await fetch(BASE + '/test/retatrutide')).text();
  check('test page offers every add-on as a checkbox', (testPage.match(/<input type="checkbox" name="addons"/g) || []).length === 12, String((testPage.match(/name="addons"/g) || []).length));
  check('test page shows the real identifiers of the substance', testPage.includes('2381089-83-2') && testPage.includes('4731.33'));
  const lookup = await (await fetch(BASE + '/verify')).text();
  check('verify page lists the latest public results and marks sample records', lookup.includes(`/verify/${DEMO}`) && lookup.includes('class="smp"'));

  // 1b. the example order: created on first boot with the sample reports, every step done, a signed sample report
  const ex = JSON.parse(await lab(`const { get, all } = require('./src/db'); const o = get('SELECT * FROM orders WHERE is_demo = 1');
    const c = o ? get('SELECT c.public_id, c.is_demo, c.is_public FROM certificates c JOIN order_samples s ON s.id = c.sample_id WHERE s.order_id = ?', o.id) : null;
    console.log(JSON.stringify({ no: o ? o.order_no : '', status: o ? o.status : '', email: o ? o.email : '', amount: o ? o.pay_amount : '', events: o ? all('SELECT status, at FROM order_events WHERE order_id = ? ORDER BY id', o.id) : [],
      mails: o ? all('SELECT kind, status, body_text FROM emails WHERE order_id = ? ORDER BY id', o.id) : [], cert: c, brand: require('./src/db').setting('brand_name') }));`));
  check('first boot created the example order, complete with a report', /^ORD-[2-9A-Z]{5}$/.test(ex.no) && ex.status === 'certificate_issued' && !!ex.cert, JSON.stringify({ no: ex.no, status: ex.status }));
  check('the example order went through all seven steps on dates in the past', ex.events.map((e) => e.status).join() === 'awaiting_payment,paid,in_transit,received,in_analysis,analysis_complete,certificate_issued'
    && ex.events.every((e, i) => new Date(e.at) < new Date() && (i === 0 || e.at > ex.events[i - 1].at)), ex.events.map((e) => e.at).join(' '));
  check('the example order is a guest order on a reserved address with an exact USDT amount', ex.email.endsWith('@example.com') && /^\d+\.\d{2}$/.test(ex.amount));
  check('the example report is a sample report and stays out of the public results', ex.cert && ex.cert.is_demo === 1 && ex.cert.is_public === 0 && !(await (await fetch(`${BASE}/results`)).text()).includes(ex.cert.public_id));
  check('the example order\'s emails are stored, never sent, and the report email links the PDF', ex.mails.length === 7 && ex.mails.every((m) => m.status === 'stored')
    && ex.mails.some((m) => m.kind === 'certificate_issued' && m.body_text.includes(`/verify/${ex.cert.public_id}/certificate.pdf?download=1`)));
  const exPage = await (await fetch(`${BASE}/order/${ex.no}`)).text();
  check('the example order page says it is example data', exPage.includes('Example order: sample data that shows every step. Not a real customer order.'));
  check('the example order page lists every step', ['Order placed', 'Payment confirmed', 'Marked as sent', 'Sample received at the lab', 'Analysis started', 'Analysis complete', 'Report issued and signed'].every((t) => exPage.includes(t))
    && (exPage.match(/class="sp done"/g) || []).length === 6 && exPage.includes('Step 7 of 7'));
  check('the example order page links its report and the PDF download', exPage.includes(`href="/verify/${ex.cert.public_id}"`) && exPage.includes(`href="/verify/${ex.cert.public_id}/certificate.pdf?download=1" download`));
  check('the example order offers no account to keep it in', !exPage.includes(`/signup?order=${ex.no}`));
  const trackPage = await (await fetch(`${BASE}/track`)).text();
  const exLink = await fetch(`${BASE}/order/example`, { redirect: 'manual' });
  check('the tracking page links to the example order, and /order/example finds it', trackPage.includes(`href="/order/${ex.no}"`) && trackPage.includes('See an example order') && exLink.status === 302 && exLink.headers.get('location') === `/order/${ex.no}`);
  const exReport = await (await fetch(`${BASE}/verify/${ex.cert.public_id}`)).text();
  check('the example report verifies and is marked as a sample report', exReport.includes('This report is genuine.') && exReport.includes('<span class="sflag">Sample report</span>') && exReport.includes('Private customer') && exReport.includes('Not stated by the client'));

  // 2. dead links: every internal href on the main pages resolves
  const seen = new Set();
  for (const u of ['/', '/tests', '/test/retatrutide', '/cart', '/track', '/verify', '/results', '/method', '/faq', '/about', '/send-sample', '/contact', '/terms', '/privacy', `/verify/${DEMO}`]) {
    const html = await (await fetch(BASE + u)).text();
    for (const m of html.matchAll(/href="(\/[^"#?]*)/g)) seen.add(m[1]);
  }
  const dead = [];
  for (const u of seen) { const r = await fetch(BASE + u, { redirect: 'manual' }); if (r.status >= 400) dead.push(`${u} (${r.status})`); }
  check(`no dead internal links (${seen.size} checked)`, dead.length === 0, dead.join(', '));

  // 3. order with add-ons
  const testId = Number(await lab(`const { get } = require('./src/db'); console.log(get("SELECT id FROM tests WHERE slug = 'retatrutide'").id);`));
  const blindId = Number(await lab(`const { get } = require('./src/db'); console.log(get("SELECT id FROM tests WHERE slug = 'glp-1-blind-test'").id);`));
  const a = new Jar();
  let r = await a.post('/cart/add', { test_id: testId, declared_amount: '10 mg', lot: 'RT-2291', manufacturer: 'Example Source', addons: ['endotoxin', 'fentanyl'] });
  check('add to order redirects to the cart', r.status === 302 && r.headers.get('location') === '/cart');
  await a.post('/cart/add', { test_id: blindId });
  const cart = await (await a.get('/cart')).text();
  check('cart shows test, add-ons and the total', cart.includes('Retatrutide') && cart.includes('Endotoxin (LAL)') && cart.includes('$500.00'));
  // a sample in the order can be reopened and changed in place
  const line0 = (cart.match(/href="\/test\/retatrutide\?edit=([^"#]+)(?:#buy)?"/) || [])[1] || 'missing';   // a cart line is named by its id
  const editPage = await (await a.get(`/test/retatrutide?edit=${line0}`)).text();
  check('editing a sample reopens it with its details', editPage.includes(`name="replace" value="${line0}"`) && editPage.includes('value="RT-2291"') && /value="endotoxin"[^>]* checked/.test(editPage));
  await a.post('/cart/add', { test_id: testId, replace: line0, declared_amount: '10 mg', lot: 'RT-2291', manufacturer: 'Example Source', addons: ['endotoxin', 'fentanyl'] });
  check('saving the edit replaces the sample instead of adding one', ((await (await a.get('/cart')).text()).match(/name="line"/g) || []).length === 2);
  const checkoutPage = await (await a.get('/checkout')).text();
  check('checkout offers only the configured crypto methods', ['crypto:BTC', 'crypto:USDT', 'crypto:USDC'].every((m) => checkoutPage.includes(`value="${m}"`)) && !checkoutPage.includes('value="card"') && !checkoutPage.includes('value="bank"'));
  r = await a.post('/checkout', { email: 'not-an-email', method: 'crypto:USDT', confirm: '1' });
  check('checkout rejects a malformed email', r.status === 422);
  r = await a.post('/checkout', { email: '', method: 'crypto:USDT' });
  check('checkout requires the declaration', r.status === 422);
  r = await a.post('/checkout', { email: 'customer@example.test', method: 'crypto:USDT', confirm: '1', notes: 'Handle with care', allow_public: '1' });
  const loc = r.headers.get('location') || '';
  const orderNo = (loc.match(/ORD-[A-Z0-9]{5}/) || [''])[0];
  check('order is created with an ORD-XXXXX id', r.status === 303 && !!orderNo, `${r.status} ${loc}`);
  const orderPage = await (await fetch(`${BASE}/order/${orderNo}`)).text();
  const amountA = (orderPage.match(/data-pay-amount="([\d.]+)"/) || [])[1];
  check('order page shows an exact USDT amount just below the total', !!amountA && Number(amountA) < 500 && Number(amountA) >= 499.01, amountA);
  check('order page shows sample codes', orderPage.includes(`${orderNo}-1`) && orderPage.includes(`${orderNo}-2`));
  check('order page does not expose the email address', !orderPage.includes('customer@example.test'));
  check('order page shows the address, a QR code and the matching line', orderPage.includes('REPLACE-IN-ADMIN-USDT-ADDRESS') && /class="qrbox"><div class="q"><svg/.test(orderPage) && orderPage.includes('Unique amount for matching'));
  check('a guest is offered to keep the order in an account', orderPage.includes(`/signup?order=${orderNo}`));
  const allow = async (no) => Number(await lab(`console.log(require('./src/db').get("SELECT allow_public AS v FROM orders WHERE order_no = ?", '${no}').v);`));
  check('the public-listing choice at checkout is stored on the order', (await allow(orderNo)) === 1);
  await new Jar().post(`/order/${orderNo}/public`, { allow_public: '0' });
  check('the choice can be switched off on the order page', (await allow(orderNo)) === 0);

  // 4. anonymous second order: no email, different exact amount for the same total
  const b = new Jar();
  await b.post('/cart/add', { test_id: testId, declared_amount: '10 mg', addons: ['endotoxin', 'fentanyl'] });
  await b.post('/cart/add', { test_id: blindId });
  r = await b.post('/checkout', { email: '', method: 'crypto:USDT', confirm: '1' });
  const orderNoB = ((r.headers.get('location') || '').match(/ORD-[A-Z0-9]{5}/) || [''])[0];
  const pageB = await (await fetch(`${BASE}/order/${orderNoB}`)).text();
  const amountB = (pageB.match(/data-pay-amount="([\d.]+)"/) || [])[1];
  check('order without an email address is accepted', !!orderNoB);
  check('two open orders never ask for the same amount', !!amountB && amountA !== amountB, `${amountA} vs ${amountB}`);
  check('public listing is off unless it was chosen', (await allow(orderNoB)) === 0);

  // 5. tracking by order id
  r = await fetch(`${BASE}/track?id=${orderNo.toLowerCase().replace('-', ' ')}`, { redirect: 'manual' });
  check('tracking accepts a loosely typed order id', r.status === 302 && r.headers.get('location') === `/order/${orderNo}`);
  r = await fetch(`${BASE}/track?id=ORD-ZZZZZ`);
  check('tracking an unknown id is 404 and says so', r.status === 404 && (await r.text()).includes('No order matches'));
  const st = await (await fetch(`${BASE}/order/${orderNo}/status.json`)).json();
  check('status endpoint reports awaiting_payment', st.status === 'awaiting_payment');

  // 6. the laboratory's side: payment, receipt, analysis, certificate
  await lab(`const o = require('./src/orders'); const { get } = require('./src/db'); const id = get("SELECT id FROM orders WHERE order_no = ?", '${orderNo}').id;
       await o.setStatus(id, 'paid', { actor: 'test', reference: 'tx-abc' });`);
  const paidPage = await (await fetch(`${BASE}/order/${orderNo}`)).text();
  check('after payment the order page shows shipping instructions', paidPage.includes('send your sample to the lab') && paidPage.includes(`action="/order/${orderNo}/shipped"`) && paidPage.includes('class="codechip"'));
  check('without a lab address the page says where it will appear', paidPage.includes('The lab address appears here.') && paidPage.includes('Company details coming soon.'));
  r = await new Jar().post(`/order/${orderNo}/shipped`, { carrier: 'PostNL', tracking: '3SABC123' });
  check('customer can mark the order as shipped', (await (await fetch(`${BASE}/order/${orderNo}/status.json`)).json()).status === 'in_transit');
  const certId = await lab(`const o = require('./src/orders'); const c = require('./src/certs'); const { get } = require('./src/db');
       const order = get("SELECT * FROM orders WHERE order_no = ?", '${orderNo}');
       await o.setStatus(order.id, 'received', { actor: 'test' }); await o.setStatus(order.id, 'in_analysis', { actor: 'test' });
       const samples = o.samplesOf(order.id);
       const id = c.issueCertificate({ sampleId: samples[0].id, isPublic: true, input: { hplc_purity_pct: 98.42, content_mg: 9.71, ms_observed: 4731.4, endotoxin_eu_mg: 0.12, appearance: 'White powder',
         peaks: [{ rt: 7.9, area_pct: 98.42, name: 'Retatrutide' }, { rt: 8.6, area_pct: 1.58, name: 'Oxidation' }], impurities: [{ name: 'Oxidation', shift_da: 15.99, pct: 1.58 }],
         contaminants: [{ name: 'Fentanyl and analogues', result: 'Not detected', note: 'Adulterant screen', concern: true }] } });
       c.issueCertificate({ sampleId: samples[1].id, input: { hplc_purity_pct: 99.1, ms_expected: 4113.58, ms_observed: 4113.6, peaks: [{ rt: 9.1, area_pct: 99.1, name: 'Semaglutide' }] } });
       await o.syncCertificateStatus(order.id, 'test'); console.log(id);`);
  check('certificate id has the PREFIX-XXXXXX-XXXX form', new RegExp(`^${PREFIX}-[2-9A-Z]{6}-[2-9A-Z]{4}$`).test(certId), certId);
  check('order becomes certificate_issued when every sample has a certificate', (await (await fetch(`${BASE}/order/${orderNo}/status.json`)).json()).status === 'certificate_issued');
  const donePage = await (await fetch(`${BASE}/order/${orderNo}`)).text();
  check('order page links to the certificate', donePage.includes(`/verify/${certId}`));
  check('order page shows the result, the PDF and the QR code of each report', donePage.includes('98.42') && donePage.includes(`/verify/${certId}/certificate.pdf`) && donePage.includes(`/verify/${certId}/qr.png`));
  check('order history lists every step', ['Order placed', 'Payment confirmed', 'Marked as sent', 'Sample received at the lab', 'Report issued and signed'].every((t) => donePage.includes(t)));

  // 7. the certificate: page, lookup, JSON, independent signature check
  const certPage = await (await fetch(`${BASE}/verify/${certId}`)).text();
  check('certificate page shows the entered values', certPage.includes('98.42') && certPage.includes('4731.40') && certPage.includes('RT-2291') && certPage.includes('Example Source'));
  check('report page reports a valid signature and no sample marking', certPage.includes('This report is genuine.') && certPage.includes('Digitally signed') && !certPage.includes('class="sflag"'));
  const demoPage = await (await fetch(`${BASE}/verify/${DEMO}`)).text();
  check('sample report is marked as a sample record', demoPage.includes('<span class="sflag">Sample report</span>') && demoPage.includes('Sample report: example data'));
  r = await fetch(`${BASE}/verify?id=${certId.toLowerCase().replace(/-/g, ' ')}`, { redirect: 'manual' });
  check('lookup accepts a loosely typed certificate id', r.status === 302 && r.headers.get('location') === `/verify/${certId}`);
  check('lookup of an unknown certificate is 404', (await fetch(`${BASE}/verify?id=${PREFIX}-AAAAAA-AAAA`)).status === 404);
  const json = await (await fetch(`${BASE}/verify/${certId}.json`)).json();
  const pem = await (await fetch(`${BASE}/verify/public-key.pem`)).text();
  const pub = crypto.createPublicKey(pem);
  const verify = (payload) => crypto.verify(null, Buffer.from(payload, 'utf8'), pub, Buffer.from(json.signature_base64, 'base64'));
  check('signature verifies with an independent Ed25519 check', verify(json.signed_payload) === true);
  check('a changed digit breaks the signature', verify(json.signed_payload.replace('98.42', '99.42')) === false);
  check('published hash matches the signed bytes', crypto.createHash('sha256').update(json.signed_payload).digest('hex') === json.sha256);
  const resultsPage = await (await fetch(`${BASE}/results`)).text();
  check('results page lists the public certificate', resultsPage.includes(certId));
  check('results page marks sample records and can be searched', resultsPage.includes('class="smp"') && (await (await fetch(`${BASE}/results?q=${certId}`)).text()).includes(certId) && !(await (await fetch(`${BASE}/results?q=zzzzzz`)).text()).includes(certId));

  // 8. immutability and revisions
  const immut = await lab(`const { run } = require('./src/db'); try { run("UPDATE cert_revisions SET payload = 'x' WHERE id = (SELECT MAX(id) FROM cert_revisions)"); console.log('changed'); } catch (e) { console.log('blocked'); }`);
  check('issued revisions cannot be updated in the database', immut === 'blocked');
  await lab(`const c = require('./src/certs'); c.reviseCertificate({ publicId: '${certId}', note: 'Content corrected', input: { hplc_purity_pct: 98.42, content_mg: 9.75, ms_observed: 4731.4, peaks: [{ rt: 7.9, area_pct: 98.42 }, { rt: 8.6, area_pct: 1.58 }] } });`);
  const rev2 = await (await fetch(`${BASE}/verify/${certId}`)).text();
  check('a correction appears as revision 2 with its note, revision 1 stays reachable', rev2.includes('Revision 2') && rev2.includes('Content corrected') && (await fetch(`${BASE}/verify/${certId}?rev=1`)).status === 200);
  check('revision chain still verifies', (await (await fetch(`${BASE}/verify/${certId}.json`)).json()).signature_valid === true);

  // 9. QR codes decode to the right address
  const want = `${BASE}/verify/${certId}`;
  const qrPng = Buffer.from(await (await fetch(`${BASE}/verify/${certId}/qr.png`)).arrayBuffer());
  check('QR image decodes to the verify address', decodeQr(qrPng) === want, String(decodeQr(qrPng)));
  const pdf = Buffer.from(await (await fetch(`${BASE}/verify/${certId}/certificate.pdf`)).arrayBuffer());
  check('PDF certificate is a PDF of plausible size', pdf.subarray(0, 5).toString() === '%PDF-' && pdf.length > 20000, String(pdf.length));
  if (spawnSync('pdftoppm', ['-v']).error) {
    results.push('  skip  QR inside the PDF (pdftoppm is not installed)');
  } else {
    const pdfFile = path.join(DATA, 'c.pdf'); writeFileSync(pdfFile, pdf);
    execFileSync('pdftoppm', ['-r', '160', '-f', '1', '-l', '1', '-png', pdfFile, path.join(DATA, 'c')]);
    const page = ['c-1.png', 'c-01.png'].map((f) => path.join(DATA, f)).find((f) => existsSync(f));
    const png = PNG.sync.read(readFileSync(page));
    // the QR sits in the band under the results table; its place depends on the number of rows, so the whole page is read
    const hit = jsQR(new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.length), png.width, png.height);
    check('QR code printed in the PDF decodes to the verify address', !!hit && hit.data === want, hit ? hit.data : 'not found');
  }

  // 9b. PDF downloads: a clear file name, attachment on request, HEAD and Content-Length
  const brandFile = ex.brand.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  r = await fetch(`${BASE}/verify/${ex.cert.public_id}/certificate.pdf?download=1`);
  const dlBody = Buffer.from(await r.arrayBuffer());
  check('?download=1 answers as an attachment named <Brand>-report-<ID>.pdf', r.headers.get('content-type') === 'application/pdf'
    && r.headers.get('content-disposition') === `attachment; filename="${brandFile}-report-${ex.cert.public_id}.pdf"`, r.headers.get('content-disposition'));
  check('the PDF carries a Content-Length that matches the file', Number(r.headers.get('content-length')) === dlBody.length && dlBody.subarray(0, 5).toString() === '%PDF-', `${r.headers.get('content-length')} vs ${dlBody.length}`);
  r = await fetch(`${BASE}/verify/${ex.cert.public_id}/certificate.pdf`, { method: 'HEAD' });
  check('a HEAD request answers with the same headers and no body', r.status === 200 && r.headers.get('content-type') === 'application/pdf' && Number(r.headers.get('content-length')) > 20000
    && r.headers.get('content-disposition') === `inline; filename="${brandFile}-report-${ex.cert.public_id}.pdf"` && (await r.arrayBuffer()).byteLength === 0);
  const revName = async (q) => (await fetch(`${BASE}/verify/${certId}/certificate.pdf${q}`, { method: 'HEAD' })).headers.get('content-disposition');
  check('a later revision adds -rev<N> to the name, revision 1 does not', (await revName('?download=1')) === `attachment; filename="${brandFile}-report-${certId}-rev2.pdf"` && (await revName('?rev=1')) === `inline; filename="${brandFile}-report-${certId}.pdf"`, await revName('?download=1'));
  check('the PDF of a report that does not exist is 404', (await fetch(`${BASE}/verify/${PREFIX}-AAAAAA-AAAA/certificate.pdf`, { method: 'HEAD' })).status === 404);

  // 10. emails went out over SMTP at each step, only for the order that gave an address
  await sleep(600);
  const subjects = inbox.map((m) => (m.raw.match(/^Subject: (.*)$/m) || [])[1] || '');
  check('emails are delivered through SMTP', inbox.length >= 6, `${inbox.length} messages: ${subjects.join(' | ')}`);
  check('order confirmation, payment and report emails were sent', ['received', 'Payment confirmed', 'test reports are ready'].every((k) => subjects.some((s) => s.includes(k))), subjects.join(' | '));
  check('every email went to the address on the order', inbox.every((m) => m.to.includes('customer@example.test')));

  // 10b. purge removes the example order with its report; the dashboard button, the demo function and npm run demo bring it back
  const adm = new Jar();
  await adm.post('/admin/login', { email: ENV.ADMIN_EMAIL, password: ENV.ADMIN_PASSWORD });
  let dash = await (await adm.get('/admin')).text();
  const csrf = (dash.match(/name="_csrf" value="([^"]+)"/) || [])[1] || '';
  check('the dashboard links the example order and offers no second one', dash.includes(`/admin/orders/${ex.no}`) && !dash.includes('action="/admin/samples/example-order"'));
  const exAdmin = await (await adm.get(`/admin/orders/${ex.no}`)).text();
  const adminList = await (await adm.get('/admin/orders')).text();
  check('the admin marks the example order as such', exAdmin.includes('Example order: sample data that shows every step.') && /exid"><a href="\/admin\/orders\/ORD-[A-Z0-9]{5}">ORD-[A-Z0-9]{5}<\/a><span class="tag line">Example<\/span>/.test(adminList));
  check('the admin report page offers the PDF and its download', (await (await adm.get(`/admin/certificates/${ex.cert.public_id}`)).text()).includes(`/verify/${ex.cert.public_id}/certificate.pdf?download=1" download`));
  r = await adm.post('/admin/samples/purge', { _csrf: csrf });
  const left = JSON.parse(await lab(`const { get } = require('./src/db'); const n = (s, ...p) => get(s, ...p).n;
    console.log(JSON.stringify({ orders: n('SELECT COUNT(*) AS n FROM orders WHERE is_demo = 1'), demo: n('SELECT COUNT(*) AS n FROM certificates WHERE is_demo = 1'),
      samples: n("SELECT COUNT(*) AS n FROM order_samples WHERE sample_code LIKE ?", '${ex.no}-%'), events: n('SELECT COUNT(*) AS n FROM order_events WHERE order_id NOT IN (SELECT id FROM orders)'),
      mails: n("SELECT COUNT(*) AS n FROM emails WHERE to_addr = ?", '${ex.email}'), real: n("SELECT COUNT(*) AS n FROM orders WHERE order_no = ?", '${orderNo}') }));`));
  check('purge removes the example order with its samples, history, emails and report', r.status === 302 && left.orders === 0 && left.demo === 0 && left.samples === 0 && left.events === 0 && left.mails === 0 && left.real === 1, JSON.stringify(left));
  check('after the purge the example order and its report are gone from the site', (await fetch(`${BASE}/order/${ex.no}`)).status === 404 && (await fetch(`${BASE}/verify/${ex.cert.public_id}`)).status === 404
    && !(await (await fetch(`${BASE}/track`)).text()).includes('See an example order') && (await fetch(`${BASE}/order/example`, { redirect: 'manual' })).headers.get('location') === '/track');
  dash = await (await adm.get('/admin')).text();
  check('the dashboard then offers to add the example order', dash.includes('action="/admin/samples/example-order"') && dash.includes('Add the example order'));
  r = await adm.post('/admin/samples/example-order', { _csrf: csrf });
  const again = await lab(`console.log(require('./src/orders').exampleOrderNo());`);
  check('the dashboard button adds it again and the audit log records it', r.status === 302 && r.headers.get('location') === `/admin/orders/${again}` && (await fetch(`${BASE}/order/${again}`)).status === 200
    && (await lab(`console.log(require('./src/db').get("SELECT COUNT(*) AS n FROM audit WHERE action = 'samples.example_order'").n);`)) === '1');
  r = await adm.post('/admin/samples/example-order', { _csrf: 'wrong' });
  check('adding the example order needs the form token', r.status === 403);
  const redo = JSON.parse(await lab(`const seed = require('./src/seed'); seed.purgeSampleData(); const a = seed.seedExampleOrder(); const b = seed.seedExampleOrder(); console.log(JSON.stringify({ a, b }));`));
  const redoPage = redo.a ? await (await fetch(`${BASE}/order/${redo.a.orderNo}`)).text() : '';
  check('the demo function recreates the example order once, complete with its report', !!redo.a && redo.b === null && redoPage.includes('Report issued and signed') && redoPage.includes(`/verify/${redo.a.publicId}/certificate.pdf?download=1`));
  await lab(`require('./src/seed').purgeSampleData();`);
  const demoScript = () => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/demo.js'], { cwd: ROOT, env: ENV, encoding: 'utf8' });
  const made = demoScript(), kept = demoScript();
  const madeNo = (made.stdout.match(/Example order (ORD-[A-Z0-9]{5}) created/) || [])[1] || '';
  check('npm run demo adds the example order to an install without one, and only once', made.status === 0 && !!madeNo && (await fetch(`${BASE}/order/${madeNo}`)).status === 200
    && kept.status === 0 && kept.stdout.includes('exists already'), made.stdout + made.stderr + kept.stdout);
  check('the real order is untouched by all of this', (await (await fetch(`${BASE}/order/${orderNo}/status.json`)).json()).status === 'certificate_issued');

  // 11. admin is closed to visitors
  r = await fetch(`${BASE}/admin`, { redirect: 'manual' });
  check('admin redirects visitors to the login', r.status === 302 && /\/admin\/login/.test(r.headers.get('location') || ''), `${r.status} ${r.headers.get('location')}`);
  check('admin login page loads', (await fetch(`${BASE}/admin/login`)).status === 200);
  r = await fetch(`${BASE}/cart/add`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.example' }, body: `test_id=${testId}` });
  check('cross-site form posts are rejected', r.status === 403);
} catch (e) {
  failed++; results.push('  FAIL  test run aborted  ->  ' + (e.stack || e));
} finally {
  server.kill();
  smtp.close();
  await sleep(200);
  try { rmSync(DATA, { recursive: true, force: true }); } catch { /* temp dir is cleaned by the OS otherwise */ }
}

console.log(results.join('\n'));
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) console.log('\nServer log (tail):\n' + log.split('\n').slice(-25).join('\n'));
process.exit(failed ? 1 : 0);
