// Regression checks for the site copy, legal pages, footer and emails: `node --disable-warning=ExperimentalWarning tests/content.mjs`.
// Starts the server on a free port with its own data directory, reads the public pages over HTTP, plays the
// laboratory's side through the application's own modules and reads what the mail outbox stored.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = await new Promise((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(path.join(tmpdir(), 'lab-content-'));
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
  constructor() { this.cookies = new Map(); this.ip = `10.2.0.${nextIp++}`; }
  header() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) { for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.cookies.set(kv.slice(0, i), kv.slice(i + 1)); } }
  async get(url) { const res = await fetch(BASE + url, { headers: { cookie: this.header(), 'x-forwarded-for': this.ip }, redirect: 'manual' }); this.store(res); return res; }
  async post(url, form = {}) {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(form)) (Array.isArray(v) ? v : [v]).forEach((x) => body.append(k, x));
    const res = await fetch(BASE + url, { method: 'POST', headers: { cookie: this.header(), 'content-type': 'application/x-www-form-urlencoded', origin: BASE, 'x-forwarded-for': this.ip }, body, redirect: 'manual' });
    this.store(res); return res;
  }
}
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
const page = async (url) => (await fetch(BASE + url)).text();
const text = (html) => html.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
const main = (html) => text((html.match(/<main[\s\S]*<\/main>/) || [''])[0]);
const footer = (html) => text((html.match(/<footer[\s\S]*<\/footer>/) || [''])[0]);
const metaDesc = (html) => ((html.match(/<meta name="description" content="([^"]*)"/) || [])[1] || '');
const titleOf = (html) => ((html.match(/<title>([^<]*)<\/title>/) || [])[1] || '');
const setSetting = (k, v) => lab(`require('./src/db').setSetting(${q(k)}, ${q(v)});`);
const mails = async (where) => JSON.parse(await lab(`const { all } = require('./src/db'); console.log(JSON.stringify(all("SELECT id, kind, to_addr, subject, body_text, html FROM emails WHERE ${where} ORDER BY id")));`));
const testId = async (slug) => Number(await lab(`console.log(require('./src/db').get('SELECT id FROM tests WHERE slug = ?', ${q(slug)}).id);`));
// A guest order placed through the checkout, as a visitor would.
async function checkout(email, method, items) {
  const j = new Jar();
  for (const it of items) await j.post('/cart/add', it);
  const r = await j.post('/checkout', { email, method, confirm: '1' });
  return ((r.headers.get('location') || '').match(/ORD-[A-Z0-9]{5}/) || [''])[0];
}
// Moves an order to "analysis complete" and issues a report for each sample (demo = filled with example values).
const issue = (no, demo, { single = -1 } = {}) => lab(`const o = require('./src/orders'); const c = require('./src/certs'); const m = require('./src/mail'); const { get } = require('./src/db');
  const ord = get('SELECT * FROM orders WHERE order_no = ?', ${q(no)});
  for (const s of ['paid', 'in_transit', 'received', 'in_analysis', 'analysis_complete']) if (o.FLOW.indexOf(get('SELECT status FROM orders WHERE id = ?', ord.id).status) < o.FLOW.indexOf(s)) await o.setStatus(ord.id, s, { actor: 'test' });
  const input = { hplc_purity_pct: 99.1, content_mg: 9.8, ms_observed: 1419.5, peaks: [{ rt: 7.9, area_pct: 99.1, name: 'Main' }] };
  const ids = [];
  for (const [i, s] of o.samplesOf(ord.id).entries()) {
    if (s.cert) continue;
    const id = c.issueCertificate({ sampleId: s.id, input, isDemo: ${JSON.stringify(demo)}[i] === true });
    ids.push(id);
    if (i === ${single}) { await m.sendReportEmail(ord.id, id); break; }
  }
  await o.syncCertificateStatus(ord.id, 'test');
  console.log(JSON.stringify(ids));`);

// ---- start the app ------------------------------------------------------------------------
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: ROOT, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
server.stdout.on('data', (d) => { log += d; }); server.stderr.on('data', (d) => { log += d; });
for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch { /* not up yet */ } await sleep(250); }

try {
  // 1. every content page has its own description, and /method has one name everywhere (content-14)
  const DEFAULT_DESC = 'Independent lab testing for peptides, SARMs, steroids and pharma compounds. Identity, purity and content, delivered as a signed report that anyone can verify.';
  const descs = {};
  for (const u of ['/method', '/verify', '/track', '/send-sample', '/faq', '/about', '/contact', '/terms', '/privacy']) descs[u] = metaDesc(await page(u));
  const missing = Object.entries(descs).filter(([, d]) => !d || d === DEFAULT_DESC).map(([u]) => u);
  check('each content page has its own meta description', missing.length === 0 && new Set(Object.values(descs)).size === Object.keys(descs).length, missing.join(', '));
  const home = await page('/');
  const method = await page('/method');
  check('/method is called "The lab" in the title, the nav and the footer', titleOf(method).startsWith('The lab ·') && footer(home).includes('The lab') && !footer(home).includes('Our method') && !text(await page('/about')).includes('Our method'));
  check('a test page title is the name in its heading', titleOf(await page('/test/blind-peptide-screening')).startsWith('Blind Peptide Screening ·') && titleOf(await page('/test/bpc-157')).startsWith('BPC-157 test ·') && !/ analysis ·/.test(titleOf(await page('/test/glp-1-blind-test'))));

  // 2. the identification-only screening does not promise an amount (content-07)
  const idOnly = main(await page('/test/blind-steroid-screening-id-only'));
  check('the ID-only screening page promises no quantity', !/Quantified once identified|What was found is quantified|only then quantified|Concentration reported/.test(idOnly) && idOnly.includes('without quantification') && idOnly.includes('no amount'), idOnly.match(/[^.]*quantif[^.]*/gi)?.join(' | '));
  const oil = main(await page('/test/blind-steroid-screening-oil'));
  check('a quantifying screening still shows its quantity', oil.includes('Quantified once identified') && oil.includes('only then quantified'));

  // 3. the method page claims only what the catalog does (content-10)
  check('/method no longer says every test includes the core measurements', !/included in every test|Every report shows the same core measurements|each with identity and the measurements above/.test(text(method)) && text(method).includes('where it applies, purity and content'));

  // 4. one word for the report, one for its ID, one way to state turnaround (content-11, visual-07)
  const terms = await page('/terms');
  const privacy = await page('/privacy');
  check('terms and privacy say "report", never "certificate"', !/certificate/i.test(main(terms)) && !/certificate/i.test(main(privacy)) && main(terms).includes('6. Reports') && main(privacy).includes('Reports'));
  const demoReport = await page('/verify/VD-DEMO-2025');
  check('the report page names its ID "Report ID" and keeps "key" for the signing key', main(demoReport).includes('Report ID VD-DEMO-2025') && !/Verification key|Key VD-|Certificate of analysis/.test(main(demoReport)) && main(demoReport).includes('Public key'));
  check('the home page report card says "Test report"', !home.includes('Certificate of analysis') && home.includes('<small>Test report</small>'));
  const turnaround = [home, await page('/faq'), await page('/send-sample'), await page('/contact')].map(main).join(' ');
  check('turnaround is stated in working days, never business days', !/business day/i.test(turnaround) && turnaround.includes('working days'));
  check('the test page states its turnaround in working days', /Turnaround 7 working days/.test(main(await page('/test/blind-peptide-screening'))));

  // 4b. turnaround in working days everywhere, with the singular; the catalog column; privacy and about (content-02, content-11, rv-design-07, content-n4, content-n9, rv-design-02)
  const readoutOf = (html) => (html.match(/<div class="readout[\s\S]*?<\/section>/) || [''])[0];
  check('a fresh install reads "5 working days · Turnaround target"', readoutOf(home).includes('<div class="v">5 <small>working days</small></div><div class="k">Turnaround target</div>') && !/<small>days<\/small>/.test(home), readoutOf(home).replace(/\s+/g, ' ').slice(0, 400));
  await setSetting('turnaround_target_days', '1');
  const home1 = await page('/');
  check('a target of one reads "1 working day" on the home read-out, the home steps and the FAQ', home1.includes('<div class="v">1 <small>working day</small></div><div class="k">Turnaround target</div>') && text(home1).includes('About 1 working day after your sample arrives')
    && main(await page('/faq')).includes('The target is 1 working day from the day your sample arrives') && main(await page('/send-sample')).includes('The target is 1 working day from receipt'));
  await setSetting('turnaround_target_days', '5');
  const catalog = await page('/tests');
  const heads = [home, catalog, await page('/test/retatrutide')].map((h) => (h.match(/<div class="lhead">[\s\S]*?<\/div>/) || [''])[0]);
  check('the catalog column is headed "Working days" on the home page, /tests and the related tests of a test page', heads.every((h) => h.includes('<span>Working days</span>') && !h.includes('<span>Time</span>')), heads.map((h) => h.slice(0, 120)).join(' | '));
  check('catalog rows show the number of working days, with the unit for screen readers, and never "N days"', /<span class="rdays">5<span class="sr"> working days<\/span><\/span>/.test(catalog) && /<span class="rdays">7<span class="sr"> working days<\/span><\/span>/.test(catalog) && !/rdays">\d+ days/.test(catalog + home));
  const priv2 = main(privacy);
  check('privacy: the cookie holds only a random session ID; the session is kept on the server and deleted after 30 idle days', priv2.includes('holds only a random session ID') && priv2.includes('stored on our server') && priv2.includes('deleted after 30 days without a visit') && !priv2.includes('holds the contents of your order'));
  const aboutNow = main(await page('/about'));
  check('about: a report is identified by the laboratory\'s own sample number, not the code given at order time', !aboutNow.includes('Each sample gets a code when you order, and its report names that code') && aboutNow.includes("identified by the laboratory's own sample number") && aboutNow.includes('never shows your order ID'));

  // 5. privacy lists what is stored, terms say how to cancel (content-12)
  const priv = main(privacy);
  check('privacy lists the optional name, two-step secret, contact messages, lab note and tracking number', ['optional name', 'two-step sign-in', 'contact form', 'note for the lab', 'tracking number'].every((s) => priv.includes(s)));
  check('privacy says the account can be deleted under Account > Security', priv.includes('delete your account yourself under Account > Security') && privacy.includes('href="/account/security#delete"'));
  check('terms say how to cancel an order', main(terms).includes('To cancel, use the contact form and quote your order ID'));

  // 6. one packing rule and the right amount of sample (content-13)
  const send = main(await page('/send-sample'));
  check('send-sample, the test page and the home steps give one packing rule', send.includes('rigid box or a padded envelope') && !send.includes('not a plain envelope')
    && main(await page('/test/bpc-157')).includes('rigid box or a padded envelope') && text(home).includes('One vial is usually enough; the test page says exactly what to send.'));

  // 7. hero and footer say what the rest of the site says (content-20)
  check('the hero badge and lede match the rest of the site', text(home).includes('We sell tests, nothing else.') && !text(home).includes('We never sell.') && text(home).includes('Identity, purity and content for peptides') && !/purity and dose/.test(home));
  check('the footer calls the business a laboratory', footer(home).includes('An independent testing laboratory.') && !/platform/i.test(footer(home)));

  // 8. the footer lists only the payment methods on offer (content-17)
  check('the footer lists the three crypto assets while all are set', footer(home).includes('BTC · USDT · USDC'));
  await setSetting('usdc_address', '');
  const noUsdc = footer(await page('/about'));
  check('without a USDC address the footer drops USDC', noUsdc.includes('BTC · USDT') && !noUsdc.includes('USDC'));
  await setSetting('pay_crypto_enabled', '0');
  check('with crypto switched off the footer lists no asset', !/BTC|USDT/.test(footer(await page('/terms'))));
  await setSetting('pay_crypto_enabled', '1');
  await setSetting('usdc_address', 'REPLACE-IN-ADMIN-USDC-ADDRESS');

  // 9. emails: network, test mode, sample amounts, packing, sample reports, plural, order link, footer (guest-12, guest-13, guest-16, content-04, content-13, content-22)
  const signup = new Jar();
  await signup.post('/signup', { email: 'reader@example.test', password: 'a long sentence works', name: 'Reader' });
  let acct = [];
  for (let i = 0; i < 10 && !acct.length; i++) { acct = await mails("kind = 'account_verify' AND to_addr = 'reader@example.test'"); if (!acct.length) await sleep(150); }
  check('the account email ends with the same company line as the order emails', !!acct.length && acct[0].body_text.trimEnd().endsWith('--\nVialidated · Company details coming soon') && acct[0].html.includes('independent testing laboratory'));
  const bpc = await testId('bpc-157'), blind = await testId('glp-1-blind-test'), oilId = await testId('trestolone-enanthate');
  const o1 = await checkout('one@example.test', 'crypto:USDC', [{ test_id: bpc, declared_amount: '10 mg' }]);
  const [placed1] = await mails(`kind = 'placed' AND to_addr = 'one@example.test'`);
  check('the order email names the network once, without nested brackets', !!placed1 && placed1.body_text.includes('Asset: USDC · ERC-20 (Ethereum)') && !/\(\w+-20 \(/.test(placed1.body_text + placed1.html) && placed1.html.includes('· ERC-20 (Ethereum)'));
  check('while the wallets are placeholders the order email says it is test mode', placed1.body_text.includes('Test mode. The wallet addresses are placeholders, so nothing can be paid yet.') && placed1.html.includes('Test mode. The wallet addresses are placeholders'));
  await setSetting('wallets_are_placeholders', '0');
  await checkout('two@example.test', 'crypto:USDT', [{ test_id: bpc, addons: ['variance'] }, { test_id: oilId }]);
  const [placed2] = await mails(`kind = 'placed' AND to_addr = 'two@example.test'`);
  check('with real wallets the test-mode line is gone', !!placed2 && !placed2.body_text.includes('Test mode') && placed2.body_text.includes('Asset: USDT · TRC-20 (Tron)'));
  await setSetting('wallets_are_placeholders', '1');
  const o2 = (placed2.subject.match(/ORD-[A-Z0-9]{5}/) || [''])[0];
  await issue(o2, [false, false]);
  const [paid2] = await mails(`kind = 'paid' AND to_addr = 'two@example.test'`);
  check('the payment email lists what to send for each sample', !!paid2 && paid2.body_text.includes(`${o2}-1 (BPC-157): 1 unopened vial`) && paid2.body_text.includes(`${o2}-2 (Trestolone Enanthate): 1 mL of oil`) && paid2.body_text.includes('Variance testing: add a second vial from the same lot.') && !paid2.body_text.includes('One sealed, unopened vial per sample'));
  check('the payment email gives the same packing rule as the site', paid2.body_text.includes('rigid box or a padded envelope') && paid2.html.includes('rigid box or a padded envelope'));
  const [done2] = await mails(`kind = 'certificate_issued' AND to_addr = 'two@example.test'`);
  check('the final email of a two-sample order speaks in the plural and links the order in HTML too', !!done2 && done2.subject.endsWith('your test reports are ready') && done2.body_text.includes('The PDFs can be downloaded') && done2.html.includes(`/order/${o2}"`) && done2.body_text.includes(`/order/${o2}`));
  check('report emails speak of a report ID, not a verification key', done2.body_text.includes('has its own report ID') && !/verification key/i.test(done2.body_text + done2.html));
  check('a real report is not marked as a sample', !/sample report/i.test(done2.subject + done2.body_text));
  // a report filled with example values on a real order
  await issue(o1, [true]);
  const [done1] = await mails(`kind = 'certificate_issued' AND to_addr = 'one@example.test'`);
  check('a sample report on a real order is marked in the subject, the text and the HTML', !!done1 && done1.subject.startsWith('[Sample report] ') && done1.body_text.includes('This is a sample report: example data, not a real measurement') && done1.html.includes('This is a sample report: example data') && done1.body_text.includes('BPC-157 (sample report):'));
  check('the single-report email says "The PDF"', done1.body_text.includes('The PDF can be downloaded'));
  // one report while another sample is still open, then the rest
  const o3 = await checkout('three@example.test', 'crypto:BTC', [{ test_id: bpc }, { test_id: blind }]);
  await issue(o3, [true, false], { single: 0 });
  const [ready3] = await mails(`kind = 'report_ready' AND to_addr = 'three@example.test'`);
  check('the "report is ready" email marks a sample report and links the order in HTML', !!ready3 && ready3.subject.startsWith('[Sample report] ') && ready3.body_text.includes('sample report: example data') && ready3.html.includes(`/order/${o3}"`) && ready3.html.includes('Report ID'));
  await issue(o3, [true, false]);
  const [done3] = await mails(`kind = 'certificate_issued' AND to_addr = 'three@example.test'`);
  check('a mixed order marks only the sample report', !!done3 && done3.subject.startsWith('[Sample report] ') && /VD-[A-Z0-9-]+ is a sample report/.test(done3.body_text) && done3.body_text.includes('BPC-157 (sample report):') && done3.body_text.includes('GLP-1 Blind Test: '));
  const example = await mails(`kind = 'certificate_issued' AND to_addr LIKE '%@example.com'`);
  check('the example order keeps its own marking without a second one', example.length === 1 && example[0].subject.startsWith('[Example] ') && !example[0].subject.includes('[Sample report]'));

  // 10. company details: every place shows the same line, VAT and country included (admin-08, admin-15)
  check('without company details every place says they are coming soon', footer(home).includes('Vialidated. Company details coming soon.') && main(terms).includes('Company details coming soon') && main(privacy).includes('Company details coming soon'));
  for (const [k, v] of [['company_name', 'Testlab Analytics B.V.'], ['company_address', 'Teststraat 1, 1011 AB Amsterdam'], ['company_reg', '12345678'], ['company_vat', 'NL000000000B01'], ['company_country', 'Netherlands']]) await setSetting(k, v);
  const LINE = 'Testlab Analytics B.V. · Teststraat 1, 1011 AB Amsterdam · Netherlands · Reg. 12345678 · VAT NL000000000B01';
  const home2 = await page('/');
  check('the footer shows the company line once, without a double full stop', footer(home2).includes(`© ${new Date().getUTCFullYear()} ${LINE}`) && !footer(home2).includes('B.V..'));
  check('terms and privacy show the company with VAT and country', main(await page('/terms')).includes(LINE) && main(await page('/privacy')).includes(LINE));
  const contact = main(await page('/contact'));
  const about = main(await page('/about'));
  check('contact and about show VAT and country', ['Netherlands', 'VAT NL000000000B01', 'Reg. 12345678'].every((s) => contact.includes(s) && about.includes(s)));
  check('the report sheet carries the same company line', text(await page('/verify/VD-DEMO-2025')).includes(LINE));
  await lab(`await require('./src/mail').sendTest('admin@example.test');`);
  const [testMail] = await mails("kind = 'test'");
  check('a new email carries VAT and country in the HTML and the text', !!testMail && testMail.body_text.trimEnd().endsWith(`Vialidated · ${LINE}`) && testMail.html.includes('VAT NL000000000B01') && testMail.html.includes('Netherlands'));
  await lab(`require('./src/db').setSetting('company_country', ''); require('./src/db').setSetting('company_vat', '');`);
  check('empty VAT and country add nothing', footer(await page('/')).includes('Testlab Analytics B.V. · Teststraat 1, 1011 AB Amsterdam · Reg. 12345678') && !/VAT|Netherlands/.test(footer(await page('/'))));
  // a revocation reason that ends with a full stop
  const revoked = await lab(`const { get } = require('./src/db'); const id = get("SELECT public_id FROM certificates WHERE is_demo = 1 AND status = 'active' AND public_id != 'VD-DEMO-2025' ORDER BY id LIMIT 1").public_id;
    require('./src/certs').revokeCertificate(id, 'The vial does not belong to this batch.'); console.log(id);`);
  const rev = main(await page(`/verify/${revoked}`));
  check('a revocation reason ending in a full stop gets no second one', rev.includes('Reason: The vial does not belong to this batch. It must not be relied on.') && !rev.includes('batch..'));

  // 11. the old working name is gone from the package files (visual-21)
  const lock = JSON.parse(readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  check('package-lock.json carries the package name', lock.name === 'vialidated' && lock.packages[''].name === 'vialidated');
  check('no file in the package root names the old brand', !/daltonproof/i.test(readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8') + readFileSync(path.join(ROOT, 'glm-redesign-prompt.md'), 'utf8')));

  // 12. the turnaround is measured in working days, and "Samples analysed" counts samples (content-02, content-n4, content-n5, rv-j-04, rv-design-07)
  const wd = JSON.parse(await lab(`const { workingDays: w } = require('./src/store'); console.log(JSON.stringify([w('2026-11-20T10:00:00Z', '2026-11-23T09:00:00Z'), w('2026-11-24T09:00:00Z', '2026-11-24T17:00:00Z'), w('2026-11-21T10:00:00Z', '2026-11-23T10:00:00Z'), w('2026-11-16T10:00:00Z', '2026-11-20T10:00:00Z'), w('2026-11-16T10:00:00Z', '2026-11-23T10:00:00Z')]));`));
  check('working days: Friday to Monday is 1, the same day 0, Saturday to Monday 1, Monday to Friday 4, a full week 5', JSON.stringify(wd) === '[1,0,1,4,5]', JSON.stringify(wd));
  const setTurn = (no, rec, done) => lab(`const { get, run } = require('./src/db'); const id = get('SELECT id FROM orders WHERE order_no = ?', ${q(no)}).id;
    run("UPDATE order_events SET at = ? WHERE order_id = ? AND status = 'received'", ${q(rec)}, id); run("UPDATE order_events SET at = ? WHERE order_id = ? AND status = 'certificate_issued'", ${q(done)}, id);`);
  const liveNow = async () => JSON.parse(await lab(`console.log(JSON.stringify(require('./src/store').liveStats()));`));
  // the only finished real order without a sample report is o2: received on a Friday, reported on the Monday after
  await setTurn(o2, '2026-11-20T10:00:00.000Z', '2026-11-23T10:00:00.000Z');
  let live = await liveNow();
  const r1 = readoutOf(await page('/'));
  check('a sample received on Friday and reported on Monday took 1 working day, not 3 days', live.turnaround === 1 && r1.includes('<div class="v">1 <small>working day</small></div><div class="k">Average turnaround</div>'), `${live.turnaround} ${r1.replace(/\s+/g, ' ').slice(0, 300)}`);
  await setTurn(o2, '2026-11-24T09:00:00.000Z', '2026-11-24T15:00:00.000Z');
  live = await liveNow();
  const r0 = readoutOf(await page('/'));
  check('a same-day report reads "< 1 working day" and does not fall back to the target', live.turnaround === 0 && r0.includes('<div class="v">&lt; 1 <small>working day</small></div><div class="k">Average turnaround</div>') && !/0\.0/.test(r0) && !r0.includes('Turnaround target'), r0.replace(/\s+/g, ' ').slice(0, 300));
  const o4 = await checkout('', 'crypto:USDC', [{ test_id: bpc }]);
  const o4page = main(await page(`/order/${o4}`));
  check('the order stepper says "about 5 working days", like the card on the same page', o4page.includes('Report about 5 working days') && !/about \d+ days/.test(o4page), (o4page.match(/Report about[^.]{0,30}/) || [''])[0]);
  // a revoked report and its replacement are one sample
  const before = await liveNow();
  const homeBefore = readoutOf(await page('/'));
  const firstOfO2 = await lab(`const { get } = require('./src/db'); console.log(get("SELECT c.public_id FROM certificates c JOIN order_samples s ON s.id = c.sample_id JOIN orders o ON o.id = s.order_id WHERE o.order_no = ? AND c.status = 'active' ORDER BY c.id LIMIT 1", ${q(o2)}).public_id);`);
  await lab(`const c = require('./src/certs'); const { get } = require('./src/db'); const sid = get('SELECT sample_id FROM certificates WHERE public_id = ?', ${q(firstOfO2)}).sample_id;
    c.revokeCertificate(${q(firstOfO2)}, 'Wrong vial.'); c.issueCertificate({ sampleId: sid, input: { hplc_purity_pct: 98.9, peaks: [{ rt: 7.9, area_pct: 98.9, name: 'Main' }] } });`);
  const after = await liveNow();
  const homeAfter = readoutOf(await page('/'));
  const analysedCell = (h) => (h.match(/<div class="v">(\d+)<\/div><div class="k">Samples? analysed<\/div>/) || [])[1];
  check('"Samples analysed" counts a revoked report and its replacement as one sample', after.analysed === before.analysed && after.reports === before.reports + 1 && analysedCell(homeAfter) === analysedCell(homeBefore) && Number(analysedCell(homeAfter)) === before.analysed, `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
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
