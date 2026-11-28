// End-to-end checks for the admin: `node --disable-warning=ExperimentalWarning tests/admin.mjs`.
// Starts the server on a free port with its own data directory and no SMTP, works through the admin over HTTP
// and uses the application's own modules for the parts a customer or the clock would do.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const freePort = () => new Promise((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const PORT = await freePort();
const DEAD_PORT = await freePort();               // nothing listens here: an SMTP server that refuses every message
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(path.join(tmpdir(), 'lab-admin-'));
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
class Jar {
  constructor() { this.cookies = new Map(); }
  header() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) { for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.cookies.set(kv.slice(0, i), kv.slice(i + 1)); } }
  async get(url) { const res = await fetch(BASE + url, { headers: { cookie: this.header() }, redirect: 'manual' }); this.store(res); return res; }
  async text(url) { return (await this.get(url)).text(); }
  async post(url, form = {}) {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(form)) (Array.isArray(v) ? v : [v]).forEach((x) => body.append(k, x));
    const res = await fetch(BASE + url, { method: 'POST', headers: { cookie: this.header(), 'content-type': 'application/x-www-form-urlencoded', origin: BASE }, body, redirect: 'manual' });
    this.store(res); return res;
  }
}
const loc = (res) => res.headers.get('location') || '';
const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const flashOf = (html) => decode((html.match(/class="aflash [a-z]+"[^>]*><div><span>([^<]*)<\/span>/) || [])[1] || '');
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
const one = async (sql, ...p) => JSON.parse(await lab(`const { get } = require('./src/db'); console.log(JSON.stringify(get(${q(sql)}${p.map((x) => `, ${JSON.stringify(x)}`).join('')}) || null));`));
// A guest order with n samples, placed through the same module the checkout uses.
const newOrder = (email = '', n = 1, allowPublic = false) => lab(`const { get, run } = require('./src/db'); const o = require('./src/orders');
  const test = get("SELECT * FROM tests WHERE slug = 'retatrutide'");
  const lines = Array.from({ length: ${n} }, () => ({ test, addons: [], declared_amount: '10 mg', lot: '', manufacturer: '', line_cents: test.price_cents }));
  const order = o.createOrder({ email: ${q(email)}, notes: '', subtotal: test.price_cents * ${n}, pay: { method: 'crypto', asset: 'USDT', amount: (test.price_cents * ${n} / 100 - Math.random()).toFixed(2), address: 'T-test', network: 'TRC-20' }, lines });
  if (${allowPublic ? 1 : 0}) run('UPDATE orders SET allow_public = 1 WHERE id = ?', order.id);
  console.log(order.order_no);`);
const sampleIds = async (no) => JSON.parse(await lab(`const { all } = require('./src/db'); console.log(JSON.stringify(all('SELECT s.id FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE o.order_no = ? ORDER BY s.id', ${q(no)}).map((r) => r.id)));`));
const draftCount = async () => (await one("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'report_draft:%'")).n;
const draftOf = async (key) => JSON.parse(await lab(`console.log(JSON.stringify(require('./src/certs').drafts.load(${q(key)})));`));
const home = async () => (await (await fetch(BASE + '/')).text()).replace(/\s+/g, ' ');

// ---- start the app ------------------------------------------------------------------------
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: ROOT, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
server.stdout.on('data', (d) => { log += d; }); server.stderr.on('data', (d) => { log += d; });
for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch { /* not up yet */ } await sleep(250); }

try {
  const adm = new Jar();
  await adm.get('/admin/login');
  await adm.post('/admin/login', { email: ENV.ADMIN_EMAIL, password: ENV.ADMIN_PASSWORD });
  const csrf = ((await adm.text('/admin')).match(/name="_csrf" value="([^"]+)"/) || [])[1] || '';
  check('the admin signs in', csrf.length >= 16);
  const move = async (no, status, extra = {}) => { const r = await adm.post(`/admin/orders/${no}/status`, { _csrf: csrf, status, ...extra }); return flashOf(await adm.text(loc(r))); };
  const moves = async (no, ...list) => { for (const s of list) await move(no, s); };
  // The report editor over HTTP (multipart, the token in the query string as the page sends it).
  async function save(key, fields = {}, files = {}) {
    const fd = new FormData();
    fd.append('key', key); fd.append('rows_sent', '1');
    const rows = fields.rows || [['Identity', 'LC-MS', 'Retatrutide, 2180.5 Da', 'Matches', 'PASS'], ['Purity', 'HPLC-UV', '99.10 %', '≥ 98 %', 'PASS']];
    for (const r of rows) { fd.append('row_test[]', r[0]); fd.append('row_method[]', r[1]); fd.append('row_result[]', r[2]); fd.append('row_spec[]', r[3]); fd.append('row_outcome[]', r[4]); }
    for (const [k, v] of Object.entries({ title: 'Retatrutide 10 mg', analyst: 'A. Analyst', email_customer: '1', action: 'draft', ...fields })) if (k !== 'rows' && v !== null) fd.append(k, v);
    for (const [k, f] of Object.entries(files)) fd.append(k, new Blob([f.data], { type: f.type }), f.name);
    const res = await fetch(`${BASE}/admin/certificates/save?_csrf=${encodeURIComponent(csrf)}`, { method: 'POST', headers: { cookie: adm.header(), origin: BASE }, body: fd, redirect: 'manual' });
    adm.store(res); return res;
  }
  async function startReport(sampleId) {
    const r = await adm.post('/admin/certificates/new', { _csrf: csrf, sample: String(sampleId) });
    const html = await adm.text(`/admin/certificates/new?sample=${sampleId}`);
    return { res: r, html, key: (html.match(/name="key" value="([^"]+)"/) || [])[1] || '' };
  }
  async function publish(key, fields = {}, files = {}) {
    const r = await save(key, { ...fields, action: 'publish' }, files);
    if (!loc(r).includes('/confirm')) return { ok: false, res: r };
    const confirm = await adm.text(loc(r));
    const stamp = (confirm.match(/name="stamp" value="([^"]+)"/) || [])[1];
    const done = await adm.post('/admin/certificates/issue', { _csrf: csrf, key, stamp });
    return { ok: /\/admin\/certificates\/[A-Z]/.test(loc(done)), id: (loc(done).match(/certificates\/([A-Z0-9-]+)/) || [])[1], confirm, flash: flashOf(await adm.text(loc(done))) };
  }
  const ex = await one('SELECT order_no, email FROM orders WHERE is_demo = 1');
  check('a fresh install has the example order', !!ex && /^ORD-/.test(ex.order_no));

  // 1. public figures leave out sample data (content-02, guest-03, content-03, content-09)
  let page = await home();
  check('a fresh install shows the turnaround target, not an average made from the example order', page.includes('Turnaround target') && !page.includes('Average turnaround'));
  for (let i = 0; i < 3; i++) await fetch(`${BASE}/verify/VD-DEMO-2025`);
  let stats = JSON.parse(await lab(`console.log(JSON.stringify(require('./src/store').liveStats()));`));
  check('look-ups of sample reports are not counted', stats.lookups === 0 && !(await home()).includes('look-up'), JSON.stringify(stats));
  check('"Most ordered" does not count the example order', (await one(`SELECT (SELECT COUNT(*) FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE s.test_id = t.id AND o.is_demo = 0 AND o.status NOT IN ('awaiting_payment', 'cancelled', 'refunded')) AS n FROM tests t WHERE t.slug = 'semaglutide'`)).n === 0
    && readFileSync(path.join(ROOT, 'src/store.js'), 'utf8').includes("WHERE s.test_id = t.id AND o.is_demo = 0 AND o.status NOT IN"));
  const three = await newOrder('', 3);
  await moves(three, 'paid', 'received');
  page = await home();
  check('"Samples in the lab now" counts samples, not orders', page.includes('<div class="v">3</div><div class="k">Samples in the lab now</div>'), (page.match(/readout.{0,600}/) || [''])[0]);
  const single = await newOrder('', 1);
  await move(three, 'refunded');
  await moves(single, 'paid', 'received');
  check('one sample in the lab reads in the singular', (await home()).includes('<div class="v">1</div><div class="k">Sample in the lab now</div>'));
  // turnaround: a real order took 3 working days (Monday to Thursday); an order holding a sample report (as an earlier version allowed) took 10 days and does not count
  const turnReal = await newOrder('', 1), turnSample = await newOrder('', 1);
  await lab(`const o = require('./src/orders'); const c = require('./src/certs'); const { get } = require('./src/db'); const day = 86400000; const fri = Date.now() - ((new Date().getUTCDay() + 2) % 7) * day; const at = (d) => new Date(fri - d * day).toISOString();
    for (const [no, rec, demo] of [[${q(turnReal)}, 4, false], [${q(turnSample)}, 11, true]]) {
      const id = get('SELECT id FROM orders WHERE order_no = ?', no).id;
      for (const [s, d] of [['paid', rec + 1], ['received', rec], ['in_analysis', rec], ['analysis_complete', 1]]) o.applyStatus(id, s, { actor: 'test', at: at(d) });
      c.issueCertificate({ sampleId: o.samplesOf(id)[0].id, isDemo: demo, input: { hplc_purity_pct: 99.1, peaks: [{ rt: 9.1, area_pct: 99.1, name: 'Retatrutide' }] } });
      o.applyStatus(id, 'certificate_issued', { actor: 'test', at: at(1) });
    }`);
  stats = JSON.parse(await lab(`console.log(JSON.stringify(require('./src/store').liveStats()));`));
  check('the average turnaround leaves out the example order and orders with a sample report', stats.turnaround === 3, JSON.stringify(stats));
  check('the home page shows that figure', (await home()).includes('<div class="v">3 <small>working days</small></div><div class="k">Average turnaround</div>'));
  const dash3 = await adm.text('/admin');
  check('content-n4 / reg-5: the dashboard shows the same figure, written as on the home page', dash3.includes('<b>3<small>working days</small></b><span>Average turnaround</span>') && !dash3.includes('3.0<small>'));
  check('reg-10: the turnaround tile names the unit of its target', dash3.includes('<small>Received to report · target 5 working days</small>'));
  const realCert = await one("SELECT c.public_id FROM certificates c JOIN order_samples s ON s.id = c.sample_id JOIN orders o ON o.id = s.order_id WHERE o.order_no = ?", turnReal);
  await fetch(`${BASE}/verify/${realCert.public_id}`);
  stats = JSON.parse(await lab(`console.log(JSON.stringify(require('./src/store').liveStats()));`));
  check('look-ups of real reports are counted', stats.lookups >= 1, JSON.stringify(stats));

  // 2. the orders list: export, tiles, search (admin-09, admin-07, admin-14, admin-17)
  const csv = await adm.text('/admin/orders.csv');
  const csvLines = csv.trim().split('\r\n');
  check('the CSV export has an "example" column', csvLines[0].endsWith(',samples,lab_numbers,addons,reports,example'), csvLines[0]);
  check('the example order is marked in the CSV, real orders are not', csvLines.find((l) => l.startsWith(ex.order_no)).endsWith(',yes') && csvLines.find((l) => l.startsWith(single)).endsWith(',no'));
  const onway = await newOrder('', 1), lab2 = await newOrder('', 1);
  await moves(onway, 'paid', 'in_transit'); await moves(lab2, 'paid', 'received', 'in_analysis');
  let list = await adm.text('/admin/orders');
  check('the tiles link to the stages they count', list.includes('href="/admin/orders?status=onway"') && list.includes('href="/admin/orders?status=lab"') && !list.includes('href="/admin/orders?status=paid"><div>'));
  const ids = (html) => [...html.matchAll(/href="\/admin\/orders\/(ORD-[A-Z0-9]{5})"/g)].map((m) => m[1]);
  const onwayIds = ids(await adm.text('/admin/orders?status=onway')), labIds = ids(await adm.text('/admin/orders?status=lab'));
  check('"Paid, sample on its way" lists paid and in-transit orders', onwayIds.includes(onway) && !onwayIds.includes(lab2), onwayIds.join());
  check('"In the lab" lists received orders and orders in analysis', labIds.includes(lab2) && labIds.includes(single) && !labIds.includes(onway), labIds.join());
  check('an unknown status filter is ignored', (await adm.get('/admin/orders?status=constructor')).status === 200 && ids(await adm.text('/admin/orders?status=__proto__')).includes(onway));
  for (const typed of [onway.replace('-', ' '), onway.toLowerCase().replace('-', ' '), onway.slice(4).toLowerCase()]) {
    check(`the orders search finds ${onway} typed as "${typed}"`, ids(await adm.text(`/admin/orders?q=${encodeURIComponent(typed)}`)).includes(onway));
  }
  check('the search placeholder fits its field', list.includes('placeholder="Order, email or sample code"'));

  // 3. status changes say what happened to the email (admin-02, guest-05)
  const mailed = await newOrder('eve@example.test', 1);
  let f = await move(mailed, 'paid', { notify: '1' });
  check('without SMTP the flash says the email was only stored', f === `Order ${mailed} is now "Paid". The email was stored in the outbox only, because SMTP is not configured.`, f);
  check('and the outbox agrees', (await one("SELECT e.status FROM emails e JOIN orders o ON o.id = e.order_id WHERE o.order_no = ? AND e.kind = 'paid'", mailed)).status === 'stored');
  f = await move(mailed, 'received');
  check('with emailing switched off the flash says nobody was emailed', f.endsWith('The customer was not emailed.'), f);
  f = await move(single, 'in_analysis', { notify: '1' });
  check('an order without an address says so', f.endsWith('The order has no email address, so nobody was emailed.'), f);
  await lab(`const { setSetting } = require('./src/db'); setSetting('smtp_host', '127.0.0.1'); setSetting('smtp_port', '${DEAD_PORT}');`);
  f = await move(mailed, 'in_analysis', { notify: '1' });
  check('a failed delivery is reported as failed', /^Order ORD-[A-Z0-9]{5} is now "In analysis"\. The email could not be delivered \(.+\); it is in the outbox\.$/.test(f), f);
  await lab(`require('./src/db').setSetting('smtp_host', '');`);
  check('a paid order offers "Refund", not "Cancel or refund"', (await adm.text(`/admin/orders/${onway}`)).includes('Refund</a>') && !(await adm.text(`/admin/orders/${onway}`)).includes('Cancel or refund'));

  // 4. nothing changes through GET; no example values for a customer order (sec-07, admin-03)
  const [sMailed] = await sampleIds(mailed);
  let drafts = await draftCount();
  let r = await adm.get(`/admin/certificates/new?sample=${sMailed}&example=1`);
  let html = await r.text();
  check('opening the editor of a sample without a draft creates nothing', r.status === 200 && (await draftCount()) === drafts && html.includes('No report has been started for this sample yet'));
  check('it offers a POST form with the token instead', /<form class="inline" method="post" action="\/admin\/certificates\/new"><input type="hidden" name="_csrf" value="[^"]+"><input type="hidden" name="sample" value="\d+">/.test(html));
  r = await adm.get('/admin/certificates/new?test=1&manufacturer=ATTACKER');
  check('a GET with ?test= creates no sample report draft', r.status === 302 && loc(r) === '/admin/certificates/new-sample' && (await draftCount()) === drafts);
  const orderPage = await adm.text(`/admin/orders/${mailed}`);
  check('the order page starts a report with a POST, not a link', !orderPage.includes(`href="/admin/certificates/new?sample=${sMailed}"`) && orderPage.includes(`name="sample" value="${sMailed}"`));
  r = await adm.post('/admin/certificates/new', { _csrf: 'wrong', sample: String(sMailed) });
  check('starting a report needs the form token', r.status === 403 && (await draftCount()) === drafts);
  const started = await startReport(sMailed);
  check('the POST starts the draft and opens the editor', started.res.status === 303 && loc(started.res) === `/admin/certificates/new?sample=${sMailed}` && started.key === `sample-${sMailed}` && (await draftCount()) === drafts + 1);
  check('a customer order offers no "Fill with example values"', !started.html.includes('Fill with example values') && !started.html.includes('value="example"'));
  await save(started.key, { action: 'example' });
  check('the example action is refused for a customer order', (await draftOf(started.key)).generated === false);
  const reserved = (await draftOf(started.key)).public_id;
  check('a second POST keeps the reserved report number', (await startReport(sMailed)).key === started.key && (await draftOf(started.key)).public_id === reserved && /^[A-Z]+-/.test(reserved));
  const sp = await adm.text('/admin/certificates/new-sample');
  check('the sample report form is a POST with the token', /<form method="post" action="\/admin\/certificates\/new" class="sec">\s*<input type="hidden" name="_csrf"/.test(sp));
  drafts = await draftCount();
  r = await adm.post('/admin/certificates/new', { _csrf: csrf, test: '1', amount: '5 mg', lot: 'L-1' });
  check('a stand-alone sample report still starts with example values', r.status === 303 && /^\/admin\/certificates\/edit\?key=new-[a-z0-9]+$/.test(loc(r)) && (await draftOf(loc(r).split('key=')[1])).generated === true && (await draftCount()) === drafts + 1);
  // a draft filled with example values by an earlier version cannot reach the customer
  await lab(`const c = require('./src/certs'); const d = c.drafts.load(${q(started.key)}); d.generated = true; c.drafts.save(${q(started.key)}, d);`);
  r = await save(started.key, { action: 'publish' });
  html = await adm.text(loc(r));
  check('an old example-values draft on a customer order cannot be published', loc(r) === `/admin/certificates/new?sample=${sMailed}` && html.includes('holds generated example values'));
  r = await adm.get(`/admin/certificates/confirm?key=${started.key}`);
  const stampNow = (await lab(`console.log(require('./src/certs').drafts.stamp(${q(started.key)}));`));
  const issued = await adm.post('/admin/certificates/issue', { _csrf: csrf, key: started.key, stamp: stampNow });
  check('neither the check page nor signing accepts it', loc(r) === `/admin/certificates/new?sample=${sMailed}` && loc(issued) === `/admin/certificates/new?sample=${sMailed}`
    && !(await one('SELECT 1 AS x FROM certificates WHERE sample_id = ?', sMailed)) && (await one('SELECT status FROM orders WHERE order_no = ?', mailed)).status === 'in_analysis');
  await lab(`const c = require('./src/certs'); const d = c.drafts.load(${q(started.key)}); d.generated = false; c.drafts.save(${q(started.key)}, d);`);

  // 5. editor errors come back after a redirect (admin-13), times carry their zone (admin-11)
  r = await save(started.key, { action: 'draft' }, { trace_file: { data: Buffer.from('a,b\nc,d\ne,f\ng,h\ni,j\n'), type: 'text/csv', name: 't.csv' } });
  check('a save with a bad file redirects to the editor', r.status === 303 && loc(r) === `/admin/certificates/new?sample=${sMailed}`);
  html = await adm.text(loc(r));
  check('the editor then lists the problem, once', html.includes('Before this can go on, please check') && html.includes('chromatogram file') && !(await adm.text(loc(r))).includes('Before this can go on'));
  r = await save(started.key, { action: 'publish', rows: [['Identity', 'LC-MS', '', '', 'PASS']] });
  html = await adm.text(loc(r));
  check('publishing with a missing result redirects and lists it', r.status === 303 && loc(r) === `/admin/certificates/new?sample=${sMailed}` && html.includes('has no result'));
  r = await save(started.key, { action: 'pdf' });
  check('the PDF preview is fetched with a GET, so no token lands in the address bar', r.status === 303 && loc(r) === `/admin/certificates/draft.pdf?key=${started.key}` && (await adm.get(loc(r))).headers.get('content-type') === 'application/pdf');
  check('"Draft saved" shows the time with its zone', /Draft saved \d{2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} UTC</.test(html));
  const adminJs = readFileSync(path.join(ROOT, 'public/js/admin.js'), 'utf8');
  check('autosave writes the same UTC time', adminJs.includes("timeZone: 'UTC' }) + ' UTC'") && !adminJs.includes('d.getHours()'));

  // 6. a real report: the customer's listing choice (admin-10), a correction keeps its PDF (admin-06)
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
  const pub = await publish(started.key, {}, { report_pdf: { data: pdf, type: 'application/pdf', name: 'instrument.pdf' } });
  check('the report is published and the flash reports the stored email', pub.ok && pub.flash.includes('The email was stored in the outbox only'), pub.flash);
  let detail = await adm.text(`/admin/certificates/${pub.id}`);
  check('"List publicly" is disabled when the customer did not allow it', detail.includes('disabled title="The customer did not allow public listing"') && detail.includes('so this report cannot be listed'));
  r = await adm.post(`/admin/certificates/${pub.id}/public`, { _csrf: csrf, is_public: '1' });
  f = flashOf(await adm.text(loc(r)));
  check('the server refuses to list it', f === 'The customer did not allow public listing, so this report cannot be listed.' && (await one('SELECT is_public FROM certificates WHERE public_id = ?', pub.id)).is_public === 0
    && !(await (await fetch(`${BASE}/results`)).text()).includes(pub.id));
  await adm.get(`/admin/certificates/${pub.id}/revise`);
  r = await save(`revise-${pub.id}`, { action: 'publish', change_note: 'Purity corrected', email_customer: null, rows: [['Identity', 'LC-MS', 'Retatrutide, 2180.5 Da', 'Matches', 'PASS'], ['Purity', 'HPLC-UV', '99.20 %', '≥ 98 %', 'PASS']] });
  html = await adm.text(loc(r));
  check('a correction says the current instrument report stays attached', html.includes('<b>The current instrument report stays attached</b>, offered on the public page.') && !html.includes('No instrument report is attached.'));
  const stamp = (html.match(/name="stamp" value="([^"]+)"/) || [])[1];
  await adm.post('/admin/certificates/issue', { _csrf: csrf, key: `revise-${pub.id}`, stamp });
  check('and it does', (await (await fetch(`${BASE}/verify/${pub.id}`)).text()).includes(`/verify/${pub.id}/attachment`));
  await lab(`require('./src/db').run('UPDATE orders SET allow_public = 1 WHERE order_no = ?', ${q(mailed)});`);
  r = await adm.post(`/admin/certificates/${pub.id}/public`, { _csrf: csrf, is_public: '1' });
  check('once the customer allows it, it can be listed', flashOf(await adm.text(loc(r))) === 'The report is now listed in the public results.');
  await adm.post(`/admin/certificates/${pub.id}/revoke`, { _csrf: csrf, reason: 'Wrong vial measured' });
  check('the revoked report leaves its order as it was', (await one('SELECT status FROM orders WHERE order_no = ?', mailed)).status === 'certificate_issued');

  // 7. the example order: its reports are sample reports, and the purge names it (admin-12)
  const exSample = await one("SELECT s.id, c.public_id FROM order_samples s JOIN orders o ON o.id = s.order_id JOIN certificates c ON c.sample_id = s.id WHERE o.is_demo = 1");
  await adm.post(`/admin/certificates/${exSample.public_id}/revoke`, { _csrf: csrf, reason: 'Replaced by a new sample report' });
  const exStart = await startReport(exSample.id);
  const exPub = await publish(exStart.key);
  check('a report written for the example order is a sample report', exPub.ok && exStart.html.includes('This sample belongs to the example order') && (await one('SELECT is_demo FROM certificates WHERE public_id = ?', exPub.id)).is_demo === 1);
  const certsPage = await adm.text('/admin/certificates');
  check('the purge on the reports page names the example order', certsPage.includes(`data-confirm="Remove all`) && certsPage.includes(`and the example order ${ex.order_no}? Their public pages stop working.`)
    && certsPage.includes('Remove all sample reports and the example order</button>') && certsPage.includes('Real orders are not changed.'));
  const cust = await adm.text('/admin/customers');
  const guests = (await one('SELECT COUNT(*) AS n FROM orders WHERE user_id IS NULL AND is_demo = 0')).n;
  check('the customers page does not count the example order', cust.includes(`${guests} orders were placed without an account`) && cust.includes('from 1 different email address.'), (cust.match(/An account is optional[^<]*/) || [''])[0]);

  // 8. the purge removes sample data only (admin-01)
  const snapshot = () => lab(`const { all } = require('./src/db');
    console.log(JSON.stringify({
      orders: all('SELECT * FROM orders WHERE is_demo = 0 ORDER BY id'),
      samples: all('SELECT s.* FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE o.is_demo = 0 ORDER BY s.id'),
      events: all('SELECT e.* FROM order_events e JOIN orders o ON o.id = e.order_id WHERE o.is_demo = 0 ORDER BY e.id'),
      emails: all('SELECT e.* FROM emails e JOIN orders o ON o.id = e.order_id WHERE o.is_demo = 0 ORDER BY e.id'),
      certs: all('SELECT * FROM certificates WHERE is_demo = 0 ORDER BY id'),
      revisions: all('SELECT r.* FROM cert_revisions r JOIN certificates c ON c.id = r.certificate_id WHERE c.is_demo = 0 ORDER BY r.id'),
    }));`);
  const before = await snapshot();
  const parsed = JSON.parse(before);
  const mailedId = parsed.orders.find((o) => o.order_no === mailed).id;
  check('the real order to compare has a history, emails and a revoked report', parsed.events.filter((e) => e.order_id === mailedId).length >= 5 && parsed.emails.filter((e) => e.order_id === mailedId).length >= 3
    && parsed.certs.some((c) => c.public_id === pub.id && c.status === 'revoked'));
  r = await adm.post('/admin/samples/purge', { _csrf: csrf });
  const after = await snapshot();
  check('every row of every real order, its history, emails and reports is byte-for-byte the same after the purge', r.status === 302 && after === before, `${before.length} vs ${after.length} bytes`);
  check('the order whose real report was revoked keeps "Report published" and gets no note', (await one('SELECT status FROM orders WHERE order_no = ?', mailed)).status === 'certificate_issued'
    && !(await one("SELECT 1 AS x FROM order_events WHERE note LIKE '%Sample report removed%'")) && !(await (await fetch(`${BASE}/order/${mailed}`)).text()).includes('Sample report removed'));
  const left = await one('SELECT (SELECT COUNT(*) FROM certificates WHERE is_demo = 1) AS demo, (SELECT COUNT(*) FROM orders WHERE is_demo = 1) AS ex, (SELECT COUNT(*) FROM emails WHERE to_addr = ?) AS mails', ex.email);
  check('the sample reports and the example order with its emails are gone', left.demo === 0 && left.ex === 0 && left.mails === 0, JSON.stringify(left));

  // 9. the admin stylesheet and its version (visual-04, admin-16, admin-17)
  const css = readFileSync(path.join(ROOT, 'public/css/admin.css'), 'utf8');
  check('no bright lime focus halo is left in the admin stylesheet', !/198,\s*249,\s*44|#c6f92c/i.test(css) && css.includes('box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent)'));
  check('the "Draft saved" note stays visible in the phone dock', !/\.aacts \.saved,|\.aacts\.dock \.saved \{ display: none/.test(css) && css.includes('.aacts.dock .saved { flex-basis: 100%'));
  check('the report number gets the room it needs', css.includes('.g3.ids {') && started.html.includes('<div class="g g3 ids">'));
  const ver = Number(((await adm.text('/admin')).match(/admin\.css\?v=(\d+)/) || [])[1]);
  check('the admin stylesheet is loaded with a new version', ver >= 43, String(ver));
  // 10. second QA round: revoked orders, the reports card, Report ID wording, turnaround, filters, purge wording, phone menu
  // (rv-design-11, rv-design-14, admin-n3, admin-n2, rv-j-03, admin-17)
  // rv-design-11: an issued order whose report was revoked says so, everywhere the admin lists it
  let dash = await adm.text('/admin');
  const rowOf = (html, no) => (html.match(new RegExp(`${no}<\\/a>[\\s\\S]*?<\\/tr>`)) || [''])[0];
  check('rv-design-11: the dashboard lists the order with the revoked report as "Report revoked"', rowOf(dash, mailed).includes('<span class="stt bad">Report revoked</span>') && !rowOf(dash, mailed).includes('Report published'), rowOf(dash, mailed).slice(0, 300));
  check('rv-design-11: an order with an active report still reads "Report published"', rowOf(dash, turnReal).includes('Report published') && !rowOf(dash, turnReal).includes('Report revoked'));
  const listRow = async (no) => ((await adm.text(`/admin/orders?q=${no}`)).match(/<div class="at-r">[\s\S]*?<span class="act">/) || [''])[0];
  check('rv-design-11: the orders list says "Report revoked" for it too', (await listRow(mailed)).includes('<span class="stt bad">Report revoked</span>') && (await listRow(turnReal)).includes('Report published'));
  check('rv-design-11: and so do its order page and the samples waiting for a report', (await adm.text(`/admin/orders/${mailed}`)).includes('<span class="stt bad" style="font-size:.8rem">Report revoked</span>')
    && /<td class="mono" data-l="Order"><a href="\/admin\/orders\/ORD-[A-Z0-9]{5}">ORD-[A-Z0-9]{5}<\/a><\/td><td class="st"><span class="stt bad">Report revoked<\/span><\/td>/.test(await adm.text('/admin/certificates')));
  check('rv-design-11: the revoked report names its order as "Report revoked"', (await adm.text(`/admin/certificates/${pub.id}`)).includes(`${mailed}</a><small>Report revoked</small>`));
  const counts = await one("SELECT COUNT(*) AS issued, SUM(status = 'revoked') AS revoked, SUM(status = 'active' AND is_public = 1) AS listed FROM certificates WHERE is_demo = 0");
  check('rv-design-11: the reports card is "Reports issued" and counts what its lines say', dash.includes('<h2>Reports issued</h2>') && !dash.includes('Published results')
    && dash.includes(`<dt>Real reports</dt><dd>${counts.issued} <small>${counts.issued - counts.revoked} active, ${counts.revoked} revoked</small></dd>`) && dash.includes(`<dt>Listed publicly</dt><dd>${counts.listed}</dd>`) && counts.revoked >= 1, JSON.stringify(counts));
  // reg-6: the card counts reports as reports, and names the samples figure the home page shows
  const analysed = JSON.parse(await lab(`console.log(JSON.stringify(require('./src/store').liveStats().analysed));`));
  check('reg-6: the reports card adds "Samples analysed", the figure of the home page, next to the reports', dash.includes(`<dt>Samples analysed</dt><dd>${analysed} <small>Same figure as on the home page</small></dd>`)
    && (await home()).includes(`<div class="v">${analysed}</div><div class="k">Sample${analysed === 1 ? '' : 's'} analysed</div>`), `${analysed} / ${counts.issued}`);
  // rv-design-14: "Report ID" in the admin, and the turnaround formatted as on the account page
  const again = await startReport(sMailed);
  check('rv-design-14: the editor calls the number "Report ID", never "Verification key" or "Report no."', again.html.includes('<span>Report ID</span>') && again.html.includes('<span>Report ID <small>(made automatically)</small></span>')
    && !/Verification key|Report no\.|report number/i.test(again.html));
  const turnCert = (await one("SELECT c.public_id FROM certificates c JOIN order_samples s ON s.id = c.sample_id JOIN orders o ON o.id = s.order_id WHERE o.order_no = ?", turnReal)).public_id;
  check('rv-design-14: an unlisted report says anyone with the Report ID can verify it', (await adm.text(`/admin/certificates/${turnCert}`)).includes('Anyone who has the Report ID can still verify it.')
    && !/has the key/.test(readFileSync(path.join(ROOT, 'src/views/admin/cert_confirm.njk'), 'utf8')));
  await lab(`const { all, run } = require('./src/db');
    for (const i of all("SELECT order_id, at FROM order_events WHERE status = 'certificate_issued'")) {
      const t = Date.parse(i.at);
      run("UPDATE order_events SET at = ? WHERE order_id = ? AND status = 'received'", new Date(Math.max(t - 30000, Math.floor(t / 86400000) * 86400000)).toISOString(), i.order_id);
    }`);
  dash = await adm.text('/admin');
  check('rv-design-14: a turnaround under one day reads "< 1 working day", not "0.0 days"', dash.includes('<b>&lt; 1<small>working day</small></b><span>Average turnaround</span>') && !dash.includes('0.0<small>'));
  // admin-n3: a filter from a tile is shown, with a way to clear it
  let html2 = await adm.text('/admin/orders?status=onway');
  check('admin-n3: the tile that set the filter is marked', html2.includes('<a class="kp on" aria-current="page" href="/admin/orders?status=onway">') && (html2.match(/class="kp on"/g) || []).length === 1);
  check('admin-n3: the filter is named in the tab row, with a link that clears it', /<span class="fchip" title="Paid and In transit"><span class="sr">Filter: <\/span>Paid, sample on its way<small>\d+<\/small><a href="\/admin\/orders" aria-label="Clear the filter “Paid, sample on its way”"/.test(html2));
  html2 = await adm.text(`/admin/orders?status=lab&q=${encodeURIComponent(lab2)}`);
  check('admin-n3: clearing the filter keeps the search', html2.includes(`<span class="sr">Filter: </span>In the lab<small>`) && html2.includes(`<a href="/admin/orders?q=${lab2}" aria-label="Clear the filter “In the lab”"`) && html2.includes('class="kp on" aria-current="page" href="/admin/orders?status=lab"'));
  check('admin-n3: "Open orders" from the dashboard is named as well', (await adm.text('/admin/orders?status=open')).includes('<span class="sr">Filter: </span>Open orders<small>'));
  html2 = await adm.text('/admin/orders?status=paid');
  const plain = await adm.text('/admin/orders');
  check('admin-n3: a stage with its own tab, or no filter, shows no extra chip', !html2.includes('class="fchip"') && html2.includes('class="on" aria-current="page">Paid<small>') && !plain.includes('class="fchip"') && !plain.includes('class="kp on"'));
  // admin-n2: one sample report is named in the singular
  r = await adm.post('/admin/certificates/new', { _csrf: csrf, test: '1', amount: '5 mg', lot: 'L-1' });
  const onePub = await publish(loc(r).split('key=')[1], { title: 'Sample report 5 mg' });
  const confirmOf = (html) => [...html.matchAll(/action="\/admin\/samples\/purge" data-confirm="([^"]*)"/g)].map((m) => decode(m[1]));
  const certsOne = await adm.text('/admin/certificates');
  const one1 = 'Remove the 1 sample report? Its public page stops working. This cannot be undone.';
  check('admin-n2: with one sample report both purge dialogs speak of one report', onePub.ok && (await one('SELECT COUNT(*) AS n FROM certificates WHERE is_demo = 1')).n === 1
    && confirmOf(await adm.text('/admin')).join() === one1 && confirmOf(certsOne).join() === one1, JSON.stringify([confirmOf(await adm.text('/admin')), confirmOf(certsOne)]));
  check('admin-n2: and so do the texts beside them', certsOne.includes('1 sample report is stored. It is marked “Sample report” wherever it appears. Remove it before') && certsOne.includes('>Remove the sample report</button>')
    && (await adm.text('/admin')).includes('1 sample report is still present. Remove it before real results are published.'));
  // rv-j-03 and admin-17: the account menu on phones, and the search field of the orders list
  check('rv-j-03: on narrow screens the admin bar keeps a stacking context above the page', css.includes('@media (max-width: 960px) { .abar { position: relative; z-index: 50; }') && !css.includes('.abar { position: static; }'));
  const cancelled = await newOrder('', 1);
  await move(cancelled, 'cancelled');
  const { createRequire } = await import('node:module');
  let chromium = null;
  try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* optional */ }
  if (!chromium) results.push('  skip  browser checks: Playwright is not installed');
  else {
    const browser = await chromium.launch();
    try {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await ctx.addCookies([...adm.cookies].map(([name, value]) => ({ name, value, url: BASE })));
      const p = await ctx.newPage();
      for (const w of [390, 760]) {
        await p.setViewportSize({ width: w, height: 844 });
        for (const url of ['/admin', '/admin/orders', `/admin/orders/${onway}`, '/admin/certificates', `/admin/certificates/${turnCert}`, '/admin/settings']) {
          await p.goto(BASE + url);
          await p.click('details.me summary');
          const covered = await p.evaluate(() => [...document.querySelectorAll('.memenu a, .memenu button')].filter((el) => { const b = el.getBoundingClientRect(); return !el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)); }).map((el) => el.textContent.trim()));
          check(`rv-j-03: every item of the open account menu can be tapped (${w}px, ${url})`, covered.length === 0, covered.join(', '));
        }
      }
      await p.goto(BASE + `/admin/orders/${onway}`);
      await p.click('details.me summary');
      await Promise.all([p.waitForURL((u) => u.pathname === '/admin/audit', { timeout: 5000 }).catch(() => {}), p.click('.memenu a[href="/admin/audit"]', { timeout: 5000 }).catch(() => {})]);
      check('rv-j-03: tapping "Audit log" on the order page opens the audit log, not "Refund"', new URL(p.url()).pathname === '/admin/audit', p.url());
      for (const w of [1024, 1180, 1280, 1366, 1440]) {
        await p.setViewportSize({ width: w, height: 900 });
        await p.goto(BASE + '/admin/orders');
        const m = await p.evaluate(() => {
          const bar = document.querySelector('.atabs'), f = bar.querySelector('form.sp2'), i = f.querySelector('input');
          const c = document.createElement('canvas').getContext('2d'); const cs = getComputedStyle(i); c.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
          const b = bar.getBoundingClientRect(), fr = f.getBoundingClientRect();
          return { tabs: bar.querySelectorAll('a').length, need: Math.ceil(c.measureText(i.placeholder).width), input: Math.floor(i.getBoundingClientRect().width), formRight: Math.round(fr.right), barRight: Math.round(b.right), overflow: bar.scrollWidth - bar.clientWidth, sameRow: Math.abs(fr.top - bar.querySelector('a').getBoundingClientRect().top) < 8 };
        });
        check(`admin-17: with every tab shown the search fits and nothing scrolls out of sight (${w}px)`, m.tabs === 10 && m.input >= m.need && m.formRight <= m.barRight && m.overflow <= 0, JSON.stringify(m));
        if (w === 1440) check('admin-17: at 1440 px the search keeps its place at the end of the tab row', m.sameRow, JSON.stringify(m));
      }
    } finally { await browser.close(); }
  }
  check('the admin stylesheet carries the version of this round', ver >= 52, String(ver));

  // ==== third round ====
  // reg-12: a two-sample order whose reports were both published, then one revoked, has one label on every admin page
  const pair = await newOrder('', 2);
  await moves(pair, 'paid', 'received', 'in_analysis');
  const pairIds = JSON.parse(await lab(`const certs = require('./src/certs'); const o = require('./src/orders'); const { get } = require('./src/db');
    const order = get('SELECT id FROM orders WHERE order_no = ?', ${q(pair)});
    const ids = o.samplesOf(order.id).map((s) => certs.issueCertificate({ sampleId: s.id, input: { hplc_purity_pct: 99.2, peaks: [{ rt: 9.1, area_pct: 99.2, name: 'Retatrutide' }] } }));
    await o.syncCertificateStatus(order.id, 'test');
    console.log(JSON.stringify(ids));`));
  await adm.post(`/admin/certificates/${pairIds[0]}/revoke`, { _csrf: csrf, reason: 'The vial was mislabelled at intake.' });
  const orderLine = async (id) => ((await adm.text(`/admin/certificates/${id}`)).match(new RegExp(`${pair}</a><small>[^<]*</small>`)) || [''])[0];
  check('reg-12: the page of the active report of that order reads "Report revoked", like its revoked report', (await orderLine(pairIds[1])) === `${pair}</a><small>Report revoked</small>` && (await orderLine(pairIds[0])) === `${pair}</a><small>Report revoked</small>`, `${await orderLine(pairIds[1])} | ${await orderLine(pairIds[0])}`);
  check('reg-12: and so does the order page', (await adm.text(`/admin/orders/${pair}`)).includes('<span class="stt bad" style="font-size:.8rem">Report revoked</span>'));
  // reg-6: a replacement is one more report, but no more samples
  const before6 = JSON.parse(await lab(`const s = require('./src/store').liveStats(); console.log(JSON.stringify({ analysed: s.analysed, reports: s.reports }));`));
  await lab(`const certs = require('./src/certs'); const { get } = require('./src/db');
    certs.issueCertificate({ sampleId: get('SELECT sample_id FROM certificates WHERE public_id = ?', ${q(pairIds[0])}).sample_id, input: { hplc_purity_pct: 99.2, peaks: [{ rt: 9.1, area_pct: 99.2, name: 'Retatrutide' }] } });`);
  const c6 = await one("SELECT COUNT(*) AS issued, SUM(status = 'revoked') AS revoked FROM certificates WHERE is_demo = 0");
  const dash6 = await adm.text('/admin');
  check('reg-6: after a replacement "Real reports" counts one more report and "Samples analysed" stays, as on the home page', c6.issued === before6.reports + 1
    && dash6.includes(`<dt>Real reports</dt><dd>${c6.issued} <small>${c6.issued - c6.revoked} active, ${c6.revoked} revoked</small></dd>`) && dash6.includes(`<dt>Samples analysed</dt><dd>${before6.analysed} <small>`)
    && (await home()).includes(`<div class="v">${before6.analysed}</div><div class="k">Samples analysed</div>`), JSON.stringify({ before6, c6 }));
  // rv-j-01: the laboratory number next to the sample code where the lab handles the sample
  const intake = await newOrder('', 2);
  await move(intake, 'paid');
  let pageI = await adm.text(`/admin/orders/${intake}`);
  check('rv-j-01: before receipt the order page shows no laboratory number', !/lab no\. S-/.test(pageI));
  await move(intake, 'received');
  const labNos = JSON.parse(await lab(`const { all } = require('./src/db'); console.log(JSON.stringify(all('SELECT s.id, s.sample_code, s.lab_no FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE o.order_no = ? ORDER BY s.id', ${q(intake)})));`));
  pageI = await adm.text(`/admin/orders/${intake}`);
  check('rv-j-01: marking it received gives each sample its number, shown next to its code on the order page', labNos.every((x) => /^S-[2-9A-HJKMNP-Z]{6}$/.test(x.lab_no)) && labNos.every((x) => pageI.includes(`${x.sample_code} · <span class="nowrap" title="Laboratory number, printed on the report as Sample no.">lab no. ${x.lab_no}</span>`)), JSON.stringify(labNos));
  const startPage = await adm.text(`/admin/certificates/new?sample=${labNos[1].id}`);
  check('rv-j-01: the report-start page shows the sample code and the laboratory number', startPage.includes(`<dt>Sample code</dt><dd><span class="mono">${labNos[1].sample_code}</span><small>`) && startPage.includes(`<dt>Lab no.</dt><dd><span class="mono">${labNos[1].lab_no}</span><small>`));
  check('rv-j-01: the samples waiting for a report show it too', (await adm.text('/admin/certificates')).includes(`${labNos[0].sample_code}<div class="sub nowrap" title="Laboratory number, printed on the report as Sample no.">lab no. ${labNos[0].lab_no}</div>`));
  const begun = await startReport(labNos[0].id);
  check('rv-j-01: the editor names it in its header, and its Task field starts with it', begun.html.includes(`${labNos[0].sample_code} · lab no. ${labNos[0].lab_no}`) && new RegExp(`name="task_no"[^>]*value="${labNos[0].lab_no}"|value="${labNos[0].lab_no}"[^>]*name="task_no"`).test(begun.html));
  // an order received before this version has no number yet: the order page gives it one
  const older = await newOrder('', 1);
  await moves(older, 'paid', 'received');
  await lab(`require('./src/db').run("UPDATE order_samples SET lab_no = '' WHERE order_id = (SELECT id FROM orders WHERE order_no = ?)", ${q(older)});`);
  pageI = await adm.text(`/admin/orders/${older}`);
  const olderNo = (await one('SELECT s.lab_no FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE o.order_no = ?', older)).lab_no;
  check('rv-j-01: an order received before numbers were given out gets one when its page is opened', /^S-[2-9A-HJKMNP-Z]{6}$/.test(olderNo) && pageI.includes(`lab no. ${olderNo}`), olderNo);
  // content-11: the editor speaks of the Report ID only
  check('content-11: the editor help text and its read-only field say "Report ID"', begun.html.includes('Anyone can verify the report with its Report ID.') && begun.html.includes('<span>Report ID <small>(made automatically)</small></span>') && !/Verification key/i.test(begun.html));

  // ==== fourth round: work queues, history, export, revoked report page, next step, settings, editor, tables ====
  // f4-11: the next step says who moved the order to "in transit"
  const byLab = await newOrder('', 1), byCustomer = await newOrder('', 1);
  await moves(byLab, 'paid', 'in_transit');
  await move(byCustomer, 'paid');
  await lab(`await require('./src/orders').setStatus(require('./src/db').get('SELECT id FROM orders WHERE order_no = ?', ${q(byCustomer)}).id, 'in_transit', { actor: 'customer', carrier: 'DHL', note: 'Marked as shipped by the customer' });`);
  const nextText = async (no) => decode(((await adm.text(`/admin/orders/${no}`)).match(/id="next">\s*<div><b>[^<]*<\/b><span>([^<]*)<\/span>/) || [])[1] || '');
  check('f4-11: an order the lab moved to "in transit" does not say the customer shipped it', (await nextText(byLab)) === 'The lab marked the order as in transit. Mark it as received when the sample arrives.', await nextText(byLab));
  check('f4-11: an order the customer marked as shipped still says so, with the carrier', (await nextText(byCustomer)) === 'The customer marked the sample as shipped with DHL. Mark it as received when it arrives.', await nextText(byCustomer));

  // an order with an add-on and a payment reference, through the lab to a report that is corrected, revoked, replaced and revoked again
  const f4 = await lab(`const { get } = require('./src/db'); const o = require('./src/orders');
    const test = get("SELECT * FROM tests WHERE slug = 'retatrutide'"); const addon = get("SELECT slug, name, price_cents FROM addons WHERE slug = 'endotoxin'");
    const order = o.createOrder({ email: 'f4@example.test', notes: '', subtotal: test.price_cents + addon.price_cents, pay: { method: 'crypto', asset: 'USDT', amount: '123.45', address: 'T-test', network: 'TRC-20' },
      lines: [{ test, addons: [addon], declared_amount: '10 mg', lot: '', manufacturer: '', line_cents: test.price_cents + addon.price_cents }] });
    console.log(order.order_no);`);
  await move(f4, 'paid', { reference: '0xF4TX' });
  await moves(f4, 'received', 'analysis_complete');
  const [f4Sample] = await sampleIds(f4);
  const f4First = await publish((await startReport(f4Sample)).key);
  const f4Fix = await publish(`revise-${f4First.id}`, { change_note: 'Purity re-integrated.' });
  check('f4: the order is published and its report corrected', f4First.ok && f4Fix.ok && (await one('SELECT status FROM orders WHERE order_no = ?', f4)).status === 'certificate_issued');
  const queues = async () => {
    const d = await adm.text('/admin'), o = await adm.text('/admin/orders');
    return {
      badge: Number((d.match(/Orders<i title="Orders waiting for you">(\d+)<\/i>/) || [])[1] || 0),
      open: Number((d.match(/<a class="kp" href="\/admin\/orders\?status=open"><div><b>(\d+)<\/b>/) || [])[1]),
      due: Number((d.match(/<b>(\d+)<\/b><span>Report due<\/span>/) || [])[1]),
      toWrite: Number((o.match(/<b>(\d+)<\/b><span>Reports to write<\/span>/) || [])[1]),
      done: Number((o.match(/>Done<small>(\d+)<\/small>/) || [])[1]),
    };
  };
  const listed = async (status) => (await adm.text(`/admin/orders?status=${status}`)).includes(`href="/admin/orders/${f4}"`);
  const q0 = await queues();
  const inDone = await listed('certificate_issued');
  let r4 = await adm.post(`/admin/certificates/${f4First.id}/revoke`, { _csrf: csrf, reason: 'Sample mix-up at intake' });
  const q1 = await queues();
  check('f4-7: an order whose only report was revoked counts as work: nav badge, open orders, report due, reports to write', q1.badge === q0.badge + 1 && q1.open === q0.open + 1 && q1.due === q0.due + 1 && q1.toWrite === q0.toWrite + 1, `${JSON.stringify(q0)} -> ${JSON.stringify(q1)}`);
  check('f4-7: it leaves "Done", and the filters behind the tiles list it', inDone && q1.done === q0.done - 1 && !(await listed('certificate_issued'))
    && await listed('revoked') && await listed('reports') && await listed('open'), `${JSON.stringify(q1)}`);
  check('f4-7: no extra tab crowds the tab row; the "revoked" filter is named as a filter', !(await adm.text('/admin/orders')).includes('>Report revoked<small>') && (await adm.text('/admin/orders?status=revoked')).includes('<span class="sr">Filter: </span>Report revoked<small>'));
  const dash4 = await adm.text('/admin');
  check('f4-7: "Report due" on the dashboard names the replacement and links to the reports to write', /<a href="\/admin\/orders\?status=reports" class="has"><b>\d+<\/b><span>Report due<\/span><small title="[^"]+">incl\. \d+ replacements?<\/small><\/a>/.test(dash4)
    && (await adm.text('/admin/orders')).includes('<a class="go" href="/admin/orders?status=reports">Write now</a>'));
  {
    const page = await adm.text('/admin/orders?status=reports');
    const tab = page.match(/<a href="\/admin\/orders\?status=reports" class="on" aria-current="page">Report due<small>(\d+)<\/small><\/a>/);
    const dash = Number((dash4.match(/<b>(\d+)<\/b><span>Report due<\/span>/) || [])[1]);
    const sum = [...page.matchAll(/<a href="\/admin\/orders\?status=([a-z_]+)"[^>]*>[^<]+<small>(\d+)<\/small><\/a>/g)].reduce((a, m) => a + Number(m[2]), 0);
    const allN = Number((page.match(/<a href="\/admin\/orders"[^>]*>All<small>(\d+)<\/small>/) || [])[1]);
    check('f4-7: the "Report due" tab lists the reports to write, replacements included, with the dashboard\'s count, and the tabs add up to All', !!tab && Number(tab[1]) === dash && sum === allN && !page.includes('<span class="sr">Filter: </span>'), `${tab && tab[1]} ${dash} ${sum} ${allN}`);
  }
  // f4-14: the export says what the admin shows and carries the identifiers
  const csv4 = (await adm.text('/admin/orders.csv')).trim().split('\r\n');
  const head4 = csv4[0].split(','), row4 = csv4.find((l) => l.startsWith(f4)).split(',');
  const col = (name) => row4[head4.indexOf(name)];
  const f4Lab = (await one('SELECT s.lab_no FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE o.order_no = ?', f4)).lab_no;
  check('f4-14: the CSV has lab_numbers, reports, addons and pay_reference columns', ['lab_numbers', 'reports', 'addons', 'pay_reference'].every((c) => head4.includes(c)), csv4[0]);
  check('f4-14: a revoked order reads report_revoked, with its payment reference, laboratory number, add-on and report state', col('status') === 'report_revoked' && col('pay_reference') === '0xF4TX' && col('lab_numbers') === f4Lab
    && col('addons') === 'Endotoxin (LAL)' && col('reports') === `${f4First.id}:revoked`, row4.join(','));
  // f4-16: the page of the revoked report
  let cert4 = await adm.text(`/admin/certificates/${f4First.id}`);
  check('f4-16: the revocation reason ends with a full stop, as on the public page', /<div class="errors"><b>Revoked on [^<]+\.<\/b>Sample mix-up at intake\. /.test(cert4), (cert4.match(/<div class="errors">[\s\S]{0,200}/) || [''])[0]);
  check('f4-16: no instrument report can be attached to or detached from a revoked report', !cert4.includes('name="report_pdf"') && !cert4.includes('report?remove=1') && cert4.includes('so its instrument report stays as it was'));
  r4 = await adm.post(`/admin/certificates/${f4First.id}/report?remove=1`, { _csrf: csrf });
  check('f4-16: the server refuses it too', flashOf(await adm.text(loc(r4))) === 'This report is revoked, so its instrument report can no longer be changed.');
  check('f4-16: the revoked report offers to write its replacement', new RegExp(`<form class="inline" method="post" action="/admin/certificates/new"><input type="hidden" name="_csrf" value="[^"]+"><input type="hidden" name="sample" value="${f4Sample}"><button class="btn lime" type="submit" data-once>[\\s\\S]*?Write replacement</button>`).test(cert4));
  const f4Second = await publish((await startReport(f4Sample)).key);
  cert4 = await adm.text(`/admin/certificates/${f4First.id}`);
  check('f4-16: once replaced, it links to the replacement instead', f4Second.ok && cert4.includes(`It was replaced by <a class="lnk" href="/admin/certificates/${f4Second.id}">${f4Second.id}</a>.`) && cert4.includes(`<a class="btn ghost" href="/admin/certificates/${f4Second.id}">`) && !cert4.includes('Write replacement'));
  check('f4-7: with the replacement published the order is done again', JSON.stringify(await queues()) === JSON.stringify(q0), JSON.stringify(await queues()));
  await adm.post(`/admin/certificates/${f4Second.id}/revoke`, { _csrf: csrf, reason: 'Wrong vial analysed' });
  // f4-12: the order page lists every report and its history every report event
  const page4 = await adm.text(`/admin/orders/${f4}`);
  const hist4 = [...((page4.match(/<div class="log">[\s\S]*?<\/section>/) || [''])[0]).matchAll(/<div><i><\/i>([\s\S]*?)<time/g)].map((m) => decode(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()));
  const at = (t) => hist4.findIndex((h) => h === t);
  check('f4-12: the admin history shows every report issued, corrected and revoked, newest first', at(`Report revoked ${f4Second.id} · Reason: Wrong vial analysed.`) === 0 && at(`Replacement report issued ${f4Second.id}`) === 1
    && at(`Report revoked ${f4First.id} · Reason: Sample mix-up at intake.`) === 2 && at(`Report corrected ${f4First.id} · revision 2 · Purity re-integrated.`) === 3
    && at(`Report issued ${f4First.id}`) > at('Report published All reports published') && hist4[hist4.length - 1] === 'Order placed', JSON.stringify(hist4));
  check('f4-12: the sample lists both reports with their state, each linked', page4.includes(`· reports <a class="lnk nowrap" href="/admin/certificates/${f4First.id}">${f4First.id}</a> revoked, <a class="lnk nowrap" href="/admin/certificates/${f4Second.id}">${f4Second.id}</a> revoked</span>`)
    && page4.includes(`<a class="lnk mono nowrap" href="/admin/certificates/${f4First.id}">`));

  // f4-18: a settings field that is not accepted is marked where it is
  const setPage = await adm.text('/admin/settings');
  const values = Object.fromEntries([...setPage.matchAll(/<input name="(\w+)" type="(?:text|number|email)" value="([^"]*)"/g)].map((m) => [m[1], decode(m[2])]));
  r4 = await adm.post('/admin/settings', { _csrf: csrf, ...values, contact_email: 'not-an-email' });
  const bad4 = await r4.text();
  check('f4-18: the invalid field has aria-invalid, its message next to it and the focus', r4.status === 422 && /<label class="f c6 bad"><span>Contact email<\/span>\s*<input name="contact_email" type="email" value="not-an-email"[^>]* aria-invalid="true" aria-describedby="err-contact_email" autofocus>\s*<span class="err" id="err-contact_email">Contact email is not a valid email address\.<\/span>/.test(bad4)
    && (bad4.match(/aria-invalid="true"/g) || []).length === 1, (bad4.match(/<label class="f c6 bad">[\s\S]{0,400}/) || ['no bad field'])[0]);

  // f4-13: a fresh draft shows no verdict yet
  const fresh4 = await newOrder('', 1);
  await moves(fresh4, 'paid', 'received');
  const freshPage = (await startReport((await sampleIds(fresh4))[0])).html;
  check('f4-13: the preview of a draft without results says "Pending", with no PASS and no outcome marks', freshPage.includes('<div class="pv pending">') && freshPage.includes('data-b="verdict_title">Pending</b>') && freshPage.includes('No results entered yet.')
    && !/<span class="out">PASS<\/span>/.test(freshPage) && /<span class="wait">[\s\S]*?<span id="count">No results entered yet<\/span>/.test(freshPage));

  // f4-8: every admin list turns into cards on a phone, with the state in its own cell
  for (const url of ['/admin', '/admin/emails', '/admin/audit', '/admin/certificates', '/admin/tests', '/admin/tests/addons', '/admin/tests/categories', `/admin/orders/${f4}`, `/admin/certificates/${f4First.id}`, '/admin/security']) {
    const html = await adm.text(url);
    const tables = html.match(/<table class="tbl\b[^"]*"/g) || [];
    check(`f4-8: the tables of ${url.replace(/ORD-\w+|VD-[\w-]+/, '…')} use the card layout on phones`, tables.length > 0 && tables.every((t) => /\bcards\b/.test(t)), tables.join(' '));
  }
  check('f4-8: the dashboard keeps the "Sample report" and "Revoked" marks in the state cell of its cards', /<td class="st">(<span class="tag bad">Revoked<\/span>|<span class="tag line">Sample report<\/span>)/.test(dash4));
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
