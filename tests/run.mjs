// End-to-end checks against a throw-away instance: `npm test`.
// Starts the server with its own data directory, walks the public flow over HTTP, plays the laboratory's
// part through the same modules the admin uses, and verifies signatures and QR codes independently.
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const jsQR = require('jsqr');
const { PNG } = require('pngjs');
const { SMTPServer } = require('smtp-server');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8100 + Math.floor(Math.random() * 400);
const SMTP_PORT = PORT + 1000;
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
  for (const u of ['/', '/tests', '/tests/glp-1', '/test/retatrutide', '/test/blind-peptide-screening', '/cart', '/track', '/results', '/verify', '/method', '/send-sample', '/about', '/faq', '/terms', '/privacy', '/contact', '/sitemap.xml', '/robots.txt', '/verify/public-key.pem']) {
    const r = await fetch(BASE + u);
    check(`GET ${u} is 200`, r.status === 200, String(r.status));
  }
  check('unknown page is 404', (await fetch(BASE + '/no-such-page')).status === 404);
  const home = await (await fetch(BASE + '/')).text();
  check('no placeholder text on the home page', !/lorem ipsum/i.test(home));
  check('first boot seeded the catalog', /89/.test(home));

  // 2. dead links: every internal href on the main pages resolves
  const seen = new Set();
  for (const u of ['/', '/tests', '/method', '/faq', '/about', '/send-sample', '/verify/DP-DEMO-2025']) {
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
  r = await a.post('/checkout', { email: 'not-an-email', method: 'crypto:USDT', confirm: '1' });
  check('checkout rejects a malformed email', r.status === 422);
  r = await a.post('/checkout', { email: '', method: 'crypto:USDT' });
  check('checkout requires the declaration', r.status === 422);
  r = await a.post('/checkout', { email: 'customer@example.test', method: 'crypto:USDT', confirm: '1', notes: 'Handle with care' });
  const loc = r.headers.get('location') || '';
  const orderNo = (loc.match(/ORD-[A-Z0-9]{5}/) || [''])[0];
  check('order is created with an ORD-XXXXX id', r.status === 303 && !!orderNo, `${r.status} ${loc}`);
  const orderPage = await (await fetch(`${BASE}/order/${orderNo}`)).text();
  const amountA = (orderPage.match(/class="amount">\s*([\d.]+)/) || [])[1];
  check('order page shows an exact USDT amount just below the total', !!amountA && Number(amountA) < 500 && Number(amountA) >= 499.01, amountA);
  check('order page shows sample codes', orderPage.includes(`${orderNo}-1`) && orderPage.includes(`${orderNo}-2`));
  check('order page does not expose the email address', !orderPage.includes('customer@example.test'));

  // 4. anonymous second order: no email, different exact amount for the same total
  const b = new Jar();
  await b.post('/cart/add', { test_id: testId, declared_amount: '10 mg', addons: ['endotoxin', 'fentanyl'] });
  await b.post('/cart/add', { test_id: blindId });
  r = await b.post('/checkout', { email: '', method: 'crypto:USDT', confirm: '1' });
  const orderNoB = ((r.headers.get('location') || '').match(/ORD-[A-Z0-9]{5}/) || [''])[0];
  const pageB = await (await fetch(`${BASE}/order/${orderNoB}`)).text();
  const amountB = (pageB.match(/class="amount">\s*([\d.]+)/) || [])[1];
  check('order without an email address is accepted', !!orderNoB);
  check('two open orders never ask for the same amount', !!amountB && amountA !== amountB, `${amountA} vs ${amountB}`);

  // 5. tracking by order id
  r = await fetch(`${BASE}/track?id=${orderNo.toLowerCase().replace('-', ' ')}`, { redirect: 'manual' });
  check('tracking accepts a loosely typed order id', r.status === 302 && r.headers.get('location') === `/order/${orderNo}`);
  check('tracking an unknown id is 404', (await fetch(`${BASE}/track?id=ORD-ZZZZZ`)).status === 404);
  const st = await (await fetch(`${BASE}/order/${orderNo}/status.json`)).json();
  check('status endpoint reports awaiting_payment', st.status === 'awaiting_payment');

  // 6. the laboratory's side: payment, receipt, analysis, certificate
  await lab(`const o = require('./src/orders'); const { get } = require('./src/db'); const id = get("SELECT id FROM orders WHERE order_no = ?", '${orderNo}').id;
       await o.setStatus(id, 'paid', { actor: 'test', reference: 'tx-abc' });`);
  const paidPage = await (await fetch(`${BASE}/order/${orderNo}`)).text();
  check('after payment the order page shows shipping instructions', paidPage.includes('Send your sample') && paidPage.includes('Mark as shipped'));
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
  check('certificate id has the PREFIX-XXXXXX-XXXX form', /^DP-[2-9A-Z]{6}-[2-9A-Z]{4}$/.test(certId), certId);
  check('order becomes certificate_issued when every sample has a certificate', (await (await fetch(`${BASE}/order/${orderNo}/status.json`)).json()).status === 'certificate_issued');
  const donePage = await (await fetch(`${BASE}/order/${orderNo}`)).text();
  check('order page links to the certificate', donePage.includes(`/verify/${certId}`));

  // 7. the certificate: page, lookup, JSON, independent signature check
  const certPage = await (await fetch(`${BASE}/verify/${certId}`)).text();
  check('certificate page shows the entered values', certPage.includes('98.42') && certPage.includes('4731.40') && certPage.includes('RT-2291') && certPage.includes('Example Source'));
  check('certificate page reports a valid signature and no sample marking', /Signature valid/i.test(certPage) && !certPage.includes('class="banner sample"') && !certPage.includes('verdict sample'));
  const demoPage = await (await fetch(`${BASE}/verify/DP-DEMO-2025`)).text();
  check('sample certificate is marked as a sample record', demoPage.includes('class="banner sample"') && demoPage.includes('verdict sample'));
  r = await fetch(`${BASE}/verify?id=${certId.toLowerCase().replace(/-/g, ' ')}`, { redirect: 'manual' });
  check('lookup accepts a loosely typed certificate id', r.status === 302 && r.headers.get('location') === `/verify/${certId}`);
  check('lookup of an unknown certificate is 404', (await fetch(`${BASE}/verify?id=DP-AAAAAA-AAAA`)).status === 404);
  const json = await (await fetch(`${BASE}/verify/${certId}.json`)).json();
  const pem = await (await fetch(`${BASE}/verify/public-key.pem`)).text();
  const pub = crypto.createPublicKey(pem);
  const verify = (payload) => crypto.verify(null, Buffer.from(payload, 'utf8'), pub, Buffer.from(json.signature_base64, 'base64'));
  check('signature verifies with an independent Ed25519 check', verify(json.signed_payload) === true);
  check('a changed digit breaks the signature', verify(json.signed_payload.replace('98.42', '99.42')) === false);
  check('published hash matches the signed bytes', crypto.createHash('sha256').update(json.signed_payload).digest('hex') === json.sha256);
  check('results page lists the public certificate', (await (await fetch(`${BASE}/results`)).text()).includes(certId));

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
    // the QR sits in the lower right corner of page 1
    const x0 = Math.floor(png.width * 0.72), y0 = Math.floor(png.height * 0.78), w = png.width - x0, h = png.height - y0;
    const crop = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) crop.set(png.data.subarray(((y0 + y) * png.width + x0) * 4, ((y0 + y) * png.width + x0 + w) * 4), y * w * 4);
    const hit = jsQR(crop, w, h);
    check('QR code printed in the PDF decodes to the verify address', !!hit && hit.data === want, hit ? hit.data : 'not found');
  }

  // 10. emails went out over SMTP at each step, only for the order that gave an address
  await sleep(600);
  const subjects = inbox.map((m) => (m.raw.match(/^Subject: (.*)$/m) || [])[1] || '');
  check('emails are delivered through SMTP', inbox.length >= 6, `${inbox.length} messages: ${subjects.join(' | ')}`);
  check('order confirmation, payment and certificate emails were sent', ['received', 'Payment confirmed', 'certificate is ready'].every((k) => subjects.some((s) => s.includes(k))), subjects.join(' | '));
  check('every email went to the address on the order', inbox.every((m) => m.to.includes('customer@example.test')));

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
