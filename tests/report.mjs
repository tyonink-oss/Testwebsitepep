// End-to-end checks for the test report (web sheet, PDF, signed JSON): `node --disable-warning=ExperimentalWarning tests/report.mjs`.
// Starts the server on a free port with its own data directory, issues reports through the application's own
// modules and checks them over HTTP. The PDF checks use poppler (pdftotext, pdfinfo) and the layout checks use
// Playwright with Chromium; each group is skipped, and says so, when its tool is not installed.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = await new Promise((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = mkdtempSync(path.join(tmpdir(), 'lab-report-'));
const ENV = {
  ...process.env, PORT: String(PORT), DATA_DIR: DATA, BASE_URL: BASE, NODE_ENV: 'test', DOMAIN: '',
  ADMIN_EMAIL: 'admin@example.test', ADMIN_PASSWORD: 'test-password-123', SEED_PLACEHOLDER_WALLETS: 'true', SMTP_HOST: '',
};

let passed = 0, failed = 0;
const results = [];
function check(name, cond, detail = '') {
  if (cond) { passed++; results.push(`  ok    ${name}`); } else { failed++; results.push(`  FAIL  ${name}${detail ? '  ->  ' + detail : ''}`); }
}
const skip = (what) => results.push(`  skip  ${what}`);

// ---- helpers ------------------------------------------------------------------------------
function lab(code) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', `(async () => { ${code} })().catch((e) => { console.error(e); process.exit(1); });`], { cwd: ROOT, env: ENV });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.on('close', (status) => (status === 0 ? resolve(out.trim()) : reject(new Error('lab step failed: ' + err))));
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const has = (tool) => !spawnSync(tool, ['-v']).error;
const HAS_POPPLER = has('pdftotext') && has('pdfinfo');
// The PDF sets Greek, arrows and signs from DejaVu Sans when the system has it (the Docker image installs it).
const DEJAVU = existsSync('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf');
let fileNo = 0;
async function pdfOf(url) {
  const buf = Buffer.from(await (await fetch(BASE + url)).arrayBuffer());
  const file = path.join(DATA, `r${fileNo++}.pdf`);
  writeFileSync(file, buf);
  return file;
}
const pdfPages = (file) => Number((/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [file]).toString()) || [])[1] || 0);
const pdfText = (file) => execFileSync('pdftotext', ['-layout', file, '-']).toString();
// Words with their boxes, in PDF points: [{ w, x0, x1, y0, y1 }]
function pdfWords(file) {
  const html = execFileSync('pdftotext', ['-bbox', file, '-']).toString();
  return [...html.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)]
    .map((m) => ({ x0: +m[1], y0: +m[2], x1: +m[3], y1: +m[4], w: m[5] }));
}
const json = async (id, query = '') => (await fetch(`${BASE}/verify/${id}.json${query}`)).json();

// ---- start the app ------------------------------------------------------------------------
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: ROOT, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
server.stdout.on('data', (d) => { log += d; }); server.stderr.on('data', (d) => { log += d; });
for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch { /* not up yet */ } await sleep(250); }

try {
  // The reports the checks look at, issued as the laboratory does.
  const ids = JSON.parse(await lab(`
    const certs = require('./src/certs'); const orders = require('./src/orders'); const { get } = require('./src/db'); const { seedFrom } = require('./src/util');
    const R = (test, method, result, specification, outcome = 'PASS') => ({ test, method, result, specification, outcome });
    const facts = { substance: 'Retatrutide', test: 'Retatrutide', mol_weight: 4731.33, declared_amount: '10 mg', lot: 'L-1', manufacturer: '', sample_code: 'S-TEST01', received_on: '2026-11-10', analysed_on: '2026-11-12' };
    const hplc = certs.normaliseHplc({ peaks: certs.samplePeaks('Retatrutide', 99.4, 'report-test'), seed: seedFrom('report-test:trace') });
    const base = (over = {}) => ({ title: 'Retatrutide (10 mg)', order_no: 'PO-2024-07731', task_no: '#01973', d_ordered: '2026-11-05', d_received: '2026-11-10', d_analysed: '2026-11-12', d_issued: '2026-11-13',
      client: 'Private customer', substance: 'Retatrutide', declared_amount: '10 mg', sample: 'Retatrutide (10 mg), lyophilised powder', manufacturer: '', batch: 'RT-2411',
      description: 'White lyophilised powder in a sealed glass vial.', requested: 'Retatrutide test.', comments: 'Line one.\\nLine two.', analyst: 'Laboratory analyst', analyst_role: 'Lab', hplc, ...over });
    const core = [R('Identity', 'LC-MS', 'Retatrutide, 4731.4 Da', '4731.33 ± 1 Da'), R('Purity', 'RP-HPLC', '99.40 %', '≥ 98.0 %'), R('Content', 'RP-HPLC', '10.21 mg', '9.0 – 11.0 mg')];
    const metals = [R('Arsenic (As)', 'ICP-MS', 'Not detected', '≤ 1.5 ppm'), R('Cadmium (Cd)', 'ICP-MS', 'Not detected', '≤ 0.5 ppm'), R('Lead (Pb)', 'ICP-MS', 'Not detected', '≤ 1.0 ppm'), R('Mercury (Hg)', 'ICP-MS', 'Not detected', '≤ 0.5 ppm')];
    const extra = [R('Endotoxin', 'LAL', '< 0.05 EU/mg', '< 5.0 EU/mg'), R('Sterility', 'Membrane filtration', 'No growth', 'No growth, 14 days'), R('MS purity', 'LC-MS (TIC)', '99.10 %', 'Report', 'INFO'), R('TFA content', 'Ion chromatography', '8.4 % w/w', 'Report', 'INFO'),
      R('pH', 'Potentiometric', '6.8', 'Report', 'INFO'), R('Net peptide content', 'CHNS elemental analysis', '82.1 %', 'Report', 'INFO'), R('Fentanyl and analogues', 'LC-MS/MS', 'Not detected', 'Not detected')];
    const issue = (report, sample = facts) => certs.issueCertificate({ sample, report, isDemo: false, isPublic: true });
    const out = {};
    out.r8 = issue(base({ rows: core.concat(metals, extra.slice(0, 1)) }));
    out.r14 = issue(base({ rows: core.concat(metals, extra).slice(0, 14) }));
    out.realrow = issue(base({ rows: core.concat([R('Residual solvents (methanol, acetonitrile)', 'Headspace GC-FID, USP <467>', '< 50 ppm each', '≤ 3000 ppm MeOH; ≤ 410 ppm ACN'),
      R('Bacterial endotoxins', 'LAL, kinetic chromogenic', '< 0.05 EU/mg', '< 5.0 EU/mg'), R('Sterility', 'Membrane filtration, USP <71>', 'No growth after 14 days', 'No growth, 14 days')], metals) }));
    out.long80 = issue(base({ rows: [R('X'.repeat(80), 'LC-MS', '99.1 %', 'Report', 'INFO')].concat(core) }));
    out.longtile = issue(base({ rows: [core[0], R('Purity', 'RP-HPLC', '99.40 % (area normalisation, 220 nm)', '≥ 98.0 %'), R('Content', 'RP-HPLC', 'Not quantified, below the limit of quantification (0.5 mg)', 'Report', 'INFO')] }));
    out.blend = issue(base({ title: 'Blend (5 + 5 mg)', rows: [R('Identity', 'LC-MS', 'BPC-157, TB-500', 'Report', 'INFO'), R('Purity BPC-157', 'RP-HPLC', '99.10 %', '≥ 98.0 %'), R('Purity TB-500', 'RP-HPLC', '98.70 %', '≥ 98.0 %'),
      R('Content BPC-157', 'RP-HPLC', '4.87 mg/vial', '4.5 – 5.5 mg'), R('Content TB-500', 'RP-HPLC', '5.12 mg/vial', '4.5 – 5.5 mg')].concat(metals) }));
    out.tablet = issue(base({ title: 'Tadalafil', rows: [R('Identity', 'LC-MS', 'Tadalafil, 389.4 Da', '389.40 ± 1 Da'), R('Purity', 'RP-HPLC', '99.60 %', '≥ 98.0 %'), R('Content', 'RP-HPLC', '19.60 mg per tablet', '18.0 – 22.0 mg')].concat(metals) }));
    out.uni = issue(base({ rows: [R('Identity', 'LC-MS (ESI⁺)', '[M+2H]²⁺ 356.7 m/z', 'Report', 'INFO'), R('Omega-3 (ω-3)', 'GC', '12 % κ', 'σ < 1', 'INFO'), R('Dose', 'Gravimetric', '10 µg → 9.8 µg', 'Report', 'INFO')], hplc: null }));
    out.info = issue(base({ rows: [core[0], R('Purity', 'RP-HPLC', '98.87 %', 'Report', 'INFO'), R('Content', 'RP-HPLC', '9.64 mg', 'Report', 'INFO')] }));
    out.allinfo = issue(base({ rows: [R('Purity', 'RP-HPLC', '97.20 %', 'Report', 'INFO')] }));
    out.revoked = issue(base({ rows: core.concat(metals) }));
    certs.revokeCertificate(out.revoked, 'The vial does not belong to this batch.');
    out.revs = issue(base({ rows: core.concat(metals) }));
    certs.reviseCertificate({ publicId: out.revs, report: base({ rows: core.concat(metals), comments: 'Corrected' }), note: 'Corrected the comment' });
    out.unreadable = issue(base({ rows: core.concat(metals) }));
    // a report with order facts handed in by a script: the order ID must not get into it
    out.stripped = issue(base({ order_no: 'ORD-ABCDE', task_no: 'ORD-ABCDE-1', rows: core }), { ...facts, sample_code: 'ORD-ABCDE-1', order_ref: 'ORD-ABCDE' });
    // a guest order with one sample, reported from the editor's starting values, then corrected once
    const test = get("SELECT * FROM tests WHERE slug = 'retatrutide'");
    const order = orders.createOrder({ email: '', notes: '', subtotal: test.price_cents, pay: { method: 'crypto', asset: 'USDT', amount: (test.price_cents / 100 - 0.37).toFixed(2), address: 'T-test', network: 'TRC-20' },
      lines: [{ test, addons: [], declared_amount: '10 mg', lot: '', manufacturer: '', line_cents: test.price_cents }] });
    const sample = get('SELECT * FROM order_samples WHERE order_id = ?', order.id);
    const defaults = certs.reportDefaults(sample.id);
    out.orderNo = order.order_no; out.defaultsOrderNo = defaults.order_no;
    out.ordered = certs.issueCertificate({ sampleId: sample.id, report: { ...defaults, rows: defaults.rows.map((r) => ({ ...r, result: r.result || '1.00' })), analyst: 'Laboratory analyst', hplc }, isPublic: true });
    certs.reviseCertificate({ publicId: out.ordered, report: { ...defaults, rows: defaults.rows.map((r) => ({ ...r, result: r.result || '1.00' })), analyst: 'Laboratory analyst', comments: 'Corrected' }, note: 'Correction' });
    out.labNo = get('SELECT lab_no FROM order_samples WHERE id = ?', sample.id).lab_no;
    out.validate = certs.validateReport({ ...defaults, order_no: order.order_no, rows: core, analyst: 'A', d_analysed: '2026-11-12', d_issued: '2026-11-13' });
    out.validateClean = certs.validateReport({ ...defaults, rows: core, analyst: 'A', d_received: '', d_ordered: '', d_analysed: '2026-11-12', d_issued: '2026-11-13' });
    out.example = (get("SELECT c.public_id FROM certificates c JOIN order_samples s ON s.id = c.sample_id JOIN orders o ON o.id = s.order_id WHERE o.is_demo = 1") || {}).public_id || '';
    out.demo = (get("SELECT public_id FROM certificates WHERE is_demo = 1 AND sample_id IS NULL AND public_id != 'VD-DEMO-2025' ORDER BY id LIMIT 1") || {}).public_id || '';
    console.log(JSON.stringify(out));`));

  // ---- the order ID stays off public reports (guest-01 / content-01 / sec-01) ----
  check('the editor no longer starts with the order ID in the Order field', ids.defaultsOrderNo === '', ids.defaultsOrderNo);
  let j = await json(ids.ordered, '?rev=1');
  let p = JSON.parse(j.signed_payload);
  check('a new order report carries no order ID in its signed data', !j.signed_payload.includes('ORD-') && !j.signed_payload.includes(ids.orderNo) && !('order_ref' in p.sample) && p.numbers.order === '');
  check('its sample code is the laboratory number kept with the sample', /^S-[2-9A-Z]{6}$/.test(p.sample.sample_code) && p.sample.sample_code === ids.labNo, `${p.sample.sample_code} / ${ids.labNo}`);
  j = await json(ids.ordered);
  check('a correction keeps the laboratory number and adds no order ID', j.revision === 2 && JSON.parse(j.signed_payload).sample.sample_code === ids.labNo && !j.signed_payload.includes('ORD-'));
  let page = await (await fetch(`${BASE}/verify/${ids.ordered}`)).text();
  check('the report page shows no order ID', !page.includes('ORD-') && !page.includes(ids.orderNo));
  j = await json(ids.stripped);
  check('an order ID handed in by a script is left out of the signed data', !j.signed_payload.includes('ORD-'), j.signed_payload.slice(0, 200));
  check('publishing refuses an Order field that holds an order ID', ids.validate.some((e) => /order ID/.test(e)) && !ids.validateClean.some((e) => /order ID/.test(e)), JSON.stringify(ids.validate));
  check('the example order has a report', !!ids.example);
  j = await json(ids.example);
  check("the example order's report carries no order ID", !!ids.example && !j.signed_payload.includes('ORD-'));
  page = await (await fetch(`${BASE}/verify/${ids.example}`)).text();
  check("the example order's report page shows no order ID", !page.includes('ORD-'));

  // ---- headline values (report-03), verdict line (content-18), double full stop (admin-15) ----
  page = await (await fetch(`${BASE}/verify/${ids.longtile}`)).text();
  check('a long purity or content result shows only its value in the headline', page.includes('data-b="t_purity">99.40 %</b>') && page.includes('data-b="t_content">Not quantified</b>'));
  page = await (await fetch(`${BASE}/verify/${ids.info}`)).text();
  check('a pass with rows reported for information says so', page.includes('All specified results within specification; 2 reported for information only.') && !page.includes('>All results within specification.<'));
  page = await (await fetch(`${BASE}/verify/${ids.allinfo}`)).text();
  check('a report with no specification at all does not claim one', page.includes('All results reported for information only; no specification applied.'));
  page = await (await fetch(`${BASE}/verify/${ids.r8}`)).text();
  check('a plain pass keeps its wording', page.includes('>All results within specification.<'));
  const revokedPage = await (await fetch(`${BASE}/verify/${ids.revoked}`)).text();
  check('a revocation reason that ends in a full stop gets no second one', revokedPage.includes('Reason: The vial does not belong to this batch. It must not be relied on.') && !revokedPage.includes('batch..'));

  // ---- status bar on a phone (report-04 / guest-11), print notice (report-07) ----
  check('the revoke reason and the warning are kept visible on a phone', revokedPage.includes('<span class="keep">Reason: The vial does not belong to this batch. It must not be relied on.</span>'));
  const demoPage = await (await fetch(`${BASE}/verify/VD-DEMO-2025`)).text();
  check('the sample marking in the status bar is kept visible on a phone', demoPage.includes('This report is genuine.') && demoPage.includes('<span class="keep">Sample report: example data, not a real measurement.</span>'));
  check('a revoked report carries its notice inside the sheet for printing', revokedPage.includes('<p class="sh-notice bad">This report was revoked on') && revokedPage.includes('It must not be relied on.</p>'));
  page = await (await fetch(`${BASE}/verify/${ids.revs}?rev=1`)).text();
  check('an earlier revision carries its notice inside the sheet', page.includes('<p class="sh-notice">This is an earlier revision of the report.'));
  check('a valid report has no notice', !(await (await fetch(`${BASE}/verify/${ids.r8}`)).text()).includes('sh-notice'));

  // ---- stylesheets (report-05, report-15, report-16) ----
  const docCss = readFileSync(path.join(ROOT, 'public/css/doc.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  let depth = 0, balanced = true;
  for (const ch of docCss) { if (ch === '{') depth++; else if (ch === '}') { depth--; if (depth < 0) balanced = false; } }
  check('doc.css has balanced braces, so no rule is swallowed', balanced && depth === 0, `depth ${depth}`);
  check('doc.css takes the accent from theme.css and the page colours from the approved design', !/#3d8957|#e0f0e4|#cfe8d6/i.test(docCss) && /--bg:\s*#f5f6f3/.test(docCss) && /--soft:\s*#eceee9/.test(docCss));
  const themeCss = readFileSync(path.join(ROOT, 'public/css/theme.css'), 'utf8');
  check('theme.css colours the signature icon of a revoked or unverified report red', themeCss.includes('.sigok.bad, .sigok.bad .ico { color: var(--red); }'));

  // ---- the sample flag and unreadable data (report-12, report-13) ----
  await lab(`const { run, db } = require('./src/db');
    run('UPDATE certificates SET is_demo = 0 WHERE public_id = ?', ${JSON.stringify(ids.demo)});
    db.exec('DROP TRIGGER IF EXISTS cert_revisions_no_update');
    run('UPDATE cert_revisions SET payload = substr(payload, 1, 200) WHERE certificate_id = (SELECT id FROM certificates WHERE public_id = ?)', ${JSON.stringify(ids.unreadable)});`);
  page = await (await fetch(`${BASE}/verify/${ids.demo}`)).text();
  check('a sample report stays marked when the unsigned is_demo column is cleared', page.includes('<span class="sflag">Sample report</span>') && page.includes('Sample report: example data that shows'));
  page = await (await fetch(`${BASE}/verify/${ids.unreadable}`)).text();
  check('a report whose data cannot be read shows no verdict', page.includes('could not be verified') && page.includes('data-b="verdict_title">—</b>') && !page.includes('All results within specification') && !page.includes('>PASS</b>'));

  // ---- the PDF (report-03, report-06, report-11, report-12, one A4 page) ----
  if (!HAS_POPPLER) skip('PDF checks (pdftotext / pdfinfo are not installed)');
  else {
    for (const k of ['r8', 'r14', 'realrow', 'longtile', 'blend', 'tablet']) check(`the ${k} PDF is one A4 page`, pdfPages(await pdfOf(`/verify/${ids[k]}/certificate.pdf`)) === 1);
    let file = await pdfOf(`/verify/${ids.ordered}/certificate.pdf`);
    check('the PDF of an order report shows no order ID', !pdfText(file).includes('ORD-'));
    file = await pdfOf(`/verify/${ids.example}/certificate.pdf`);
    check("the PDF of the example order's report shows no order ID", !pdfText(file).includes('ORD-'));
    file = await pdfOf(`/verify/${ids.longtile}/certificate.pdf`);
    let words = pdfWords(file);
    const pass = words.find((w) => w.w === 'PASS'), quant = words.find((w) => w.w === 'quantified');
    const title = words.find((w) => w.w === 'Retatrutide');
    check('a long headline value keeps the result strip on the page', !!pass && !!quant && pass.x0 >= 39 && quant.x1 <= 556, JSON.stringify({ pass, quant }));
    check('the title keeps its place left of the strip', !!title && !!pass && title.x1 < pass.x0, JSON.stringify({ title, pass }));
    for (const k of ['blend', 'tablet']) {
      words = pdfWords(await pdfOf(`/verify/${ids[k]}/certificate.pdf`));
      const issued = words.find((w) => w.w === 'Issued'), strip = words.find((w) => w.w === 'RESULT');
      check(`the Order / Task / Issued line of the ${k} PDF stays left of the result strip`, !!issued && !!strip && issued.x1 < strip.x0, JSON.stringify({ issued, strip }));
    }
    const uni = pdfText(await pdfOf(`/verify/${ids.uni}/certificate.pdf`));
    if (DEJAVU) check('report-11: Greek letters and signs a system font has are drawn as typed, never "?"', uni.includes('LC-MS (ESI⁺)') && uni.includes('[M+2H]²⁺') && uni.includes('Omega-3 (ω-3)') && uni.includes('12 % κ') && uni.includes('σ < 1') && !uni.includes('?'), uni.slice(0, 900));
    else check('characters missing from the PDF fonts are written out, never shown as "?"', uni.includes('LC-MS (ESI+)') && uni.includes('[M+2H]²+') && uni.includes('Omega-3 (omega-3)') && uni.includes('12 % kappa') && uni.includes('sigma < 1') && !uni.includes('?'));
    check('an arrow stays an arrow in the PDF', uni.includes('10 µg → 9.8 µg') && !uni.includes('10 µg > 9.8'));
    const rv = pdfText(await pdfOf(`/verify/${ids.revoked}/certificate.pdf`)).replace(/\s+/g, ' ');
    check('the PDF of a revoked report states the reason once, with one full stop', rv.includes('Reason: The vial does not belong to this batch. It must not be relied on.') && !rv.includes('batch..'));
    check('the PDF of a sample report stays marked when is_demo is cleared', /Sample report/.test(pdfText(await pdfOf(`/verify/${ids.demo}/certificate.pdf`))));
  }

  // ---- layout in a browser (report-02 / sec-06, report-03, report-04, report-05, report-06, report-08, report-15, report-16) ----
  let playwright = null;
  try { playwright = createRequire(import.meta.url)('playwright'); } catch { /* optional */ }
  if (!playwright) skip('browser layout checks (Playwright is not installed)');
  else {
    const browser = await playwright.chromium.launch();
    try {
      const wide = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
      const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
      const open = async (pg, id) => { await pg.goto(`${BASE}/verify/${id}`, { waitUntil: 'load' }); await pg.evaluate(() => document.fonts.ready.then(() => true)); };
      const table = () => {
        const q = (s) => document.querySelector(s), res = q('.res'), col = q('.sh-res'), side = q('.sh-side');
        const colRight = col.getBoundingClientRect().right - parseFloat(getComputedStyle(col).paddingRight);
        const outs = [...document.querySelectorAll('.res td:last-child')].map((td) => td.getBoundingClientRect().right);
        return { fits: res.getBoundingClientRect().right <= colRight + 1, clear: outs.every((x) => x <= side.getBoundingClientRect().left + 1),
          minResult: Math.min(...[...document.querySelectorAll('.res td.r')].map((td) => td.getBoundingClientRect().width)), pageW: document.documentElement.scrollWidth };
      };
      await open(wide, ids.realrow);
      let t = await wide.evaluate(table);
      check('long test, method and specification texts wrap inside the results column at 1440 px', t.fits && t.clear && t.pageW <= 1440, JSON.stringify(t));
      check('the result column keeps a readable width at 1440 px', t.minResult > 120, String(t.minResult));
      await open(phone, ids.realrow);
      t = await phone.evaluate(() => ({ w: document.documentElement.scrollWidth, r: Math.min(...[...document.querySelectorAll('.res td.r')].map((td) => td.getBoundingClientRect().width)) }));
      check('the result column keeps a readable width on a phone', t.w <= 390 && t.r > 100, JSON.stringify(t));
      for (const [pg, w] of [[wide, 1440], [phone, 390]]) {
        await open(pg, ids.long80);
        t = await pg.evaluate(() => ({ w: document.documentElement.scrollWidth, res: document.querySelector('.res').scrollWidth, col: document.querySelector('.res').parentElement.clientWidth }));
        check(`an 80-character test name does not widen the page at ${w} px`, t.w <= w && t.res <= t.col, JSON.stringify(t));
      }
      await open(wide, ids.r8);
      t = await wide.evaluate(() => document.querySelector('.sheet').getBoundingClientRect().bottom);
      check('an eight-row report fits one 1440 x 900 screen', t <= 900, String(t));
      await open(wide, ids.longtile);
      t = await wide.evaluate(() => document.querySelector('.sh-title h1').getBoundingClientRect().width);
      check('a long headline value leaves the title its width at 1440 px', t > 300, String(t));
      await open(phone, ids.longtile);
      t = await phone.evaluate(() => { const v = document.querySelector('.verdict'); return [v.scrollWidth, v.clientWidth]; });
      check('the result strip is not cut off on a phone', t[0] <= t[1], JSON.stringify(t));
      await open(phone, ids.blend);
      t = await phone.evaluate(() => { const v = document.querySelector('.ids'); return [v.scrollWidth, v.clientWidth]; });
      check('the Order / Task / Issued line wraps on a phone instead of being cut', t[0] <= t[1], JSON.stringify(t));
      await open(phone, ids.revoked);
      t = await phone.evaluate(() => ({ text: document.querySelector('.rbar .status').innerText, okb: getComputedStyle(document.querySelector('.status .okb')).display }));
      check('a phone shows the revoke reason and the warning', /Reason: The vial does not belong to this batch\./.test(t.text) && /must not be relied on/.test(t.text) && t.okb === 'grid', JSON.stringify(t));
      await open(phone, 'VD-DEMO-2025');
      t = await phone.evaluate(() => document.querySelector('.rbar .status').innerText);
      check('a phone shows that a sample report holds example data', /Sample report: example data/.test(t), t);
      await open(wide, ids.revoked);
      t = await wide.evaluate(() => ({ text: getComputedStyle(document.querySelector('.sigok')).color, icon: getComputedStyle(document.querySelector('.sigok .ico')).color }));
      check('the signature icon of a revoked report is red like its text', t.text === 'rgb(163, 39, 27)' && t.icon === 'rgb(163, 39, 27)', JSON.stringify(t));
      t = await wide.evaluate(() => ({ bg: getComputedStyle(document.body).backgroundColor, legal: getComputedStyle(document.querySelector('.legal')).backgroundColor, comments: getComputedStyle(document.querySelector('p[data-b=comments]')).whiteSpace }));
      check('the page and footer colours are those of the approved design', t.bg === 'rgb(245, 246, 243)' && t.legal === 'rgb(236, 238, 233)', JSON.stringify(t));
      check('line breaks in the comments are kept (pre-line)', t.comments === 'pre-line', t.comments);
      if (HAS_POPPLER) {
        const printed = await browser.newPage();
        await printed.emulateMedia({ media: 'print' });
        for (const k of ['r8', 'r14', 'realrow']) {
          await printed.goto(`${BASE}/verify/${ids[k]}`, { waitUntil: 'load' });
          const file = path.join(DATA, `print-${k}.pdf`);
          await printed.pdf({ path: file, format: 'A4', preferCSSPageSize: true, printBackground: true });
          check(`printing the ${k} report from the browser takes one A4 page and claims no page count`, pdfPages(file) === 1 && !pdfText(file).includes('Page 1 of 1'), String(pdfPages(file)));
        }
        await printed.goto(`${BASE}/verify/${ids.revoked}`, { waitUntil: 'load' });
        let file = path.join(DATA, 'print-revoked.pdf');
        await printed.pdf({ path: file, format: 'A4', preferCSSPageSize: true, printBackground: true });
        let text = pdfText(file).replace(/\s+/g, ' ');
        check('a printed revoked report states date, reason and warning', /This report was revoked on .* Reason: The vial does not belong to this batch\. It must not be relied on\./.test(text), text.slice(0, 300));
        await printed.goto(`${BASE}/verify/${ids.revs}?rev=1`, { waitUntil: 'load' });
        file = path.join(DATA, 'print-rev1.pdf');
        await printed.pdf({ path: file, format: 'A4', preferCSSPageSize: true, printBackground: true });
        text = pdfText(file).replace(/\s+/g, ' ');
        check('a printed earlier revision says it is an earlier revision', text.includes('This is an earlier revision of the report.'));
      } else skip('browser print checks (pdftotext / pdfinfo are not installed)');
    } finally { await browser.close(); }
  }

  // ==== second QA round: sample number, order IDs, headline strip, print, glyphs, seeded comments ====
  const ids2 = JSON.parse(await lab(`
    const certs = require('./src/certs'); const orders = require('./src/orders'); const { get, all } = require('./src/db'); const { seedFrom } = require('./src/util');
    const R = (test, method, result, specification, outcome = 'PASS') => ({ test, method, result, specification, outcome });
    const facts = { substance: 'Retatrutide', test: 'Retatrutide', mol_weight: 4731.33, declared_amount: '10 mg', lot: 'L-1', manufacturer: '', sample_code: 'S-TEST01', received_on: '2026-11-10', analysed_on: '2026-11-12' };
    const hplc = certs.normaliseHplc({ peaks: certs.samplePeaks('Retatrutide', 99.4, 'report-test'), seed: seedFrom('report-test:trace') });
    const base = (over = {}) => ({ title: 'Retatrutide (10 mg)', order_no: 'PO-7K2QF', task_no: '#01973', d_ordered: '2026-11-05', d_received: '2026-11-10', d_analysed: '2026-11-12', d_issued: '2026-11-13',
      client: 'Private customer', substance: 'Retatrutide', declared_amount: '10 mg', sample: 'Retatrutide (10 mg), lyophilised powder', manufacturer: 'Not stated by the client', batch: 'RT-2411',
      description: 'White lyophilised powder in a sealed 3 mL glass vial, grey stopper, silver crimp cap. One vial received.', requested: 'Retatrutide test, Heavy metals (As / Cd / Pb / Hg), Endotoxin (LAL).',
      comments: 'Largest single impurity: 0.12 % (oxidation).', analyst: 'Laboratory analyst', analyst_role: 'Vialidated laboratory', hplc, ...over });
    const core = [R('Identity', 'LC-MS', 'Retatrutide, 4731.4 Da', '4731.33 ± 1 Da'), R('Purity', 'RP-HPLC', '99.40 %', '≥ 98.0 %'), R('Content', 'RP-HPLC', '10.21 mg', '9.0 – 11.0 mg')];
    const metals = [R('Arsenic (As)', 'ICP-MS', 'Not detected', '≤ 1.5 ppm'), R('Cadmium (Cd)', 'ICP-MS', 'Not detected', '≤ 0.5 ppm'), R('Lead (Pb)', 'ICP-MS', 'Not detected', '≤ 1.0 ppm'), R('Mercury (Hg)', 'ICP-MS', 'Not detected', '≤ 0.5 ppm')];
    const extra = [R('Endotoxin', 'LAL', '< 0.05 EU/mg', '< 5.0 EU/mg'), R('Sterility', 'Membrane filtration', 'No growth', 'No growth, 14 days'), R('MS purity', 'LC-MS (TIC)', '99.10 %', 'Report', 'INFO'), R('TFA content', 'Ion chromatography', '8.4 % w/w', 'Report', 'INFO'),
      R('pH', 'Potentiometric', '6.8', 'Report', 'INFO'), R('Net peptide content', 'CHNS elemental analysis', '82.1 %', 'Report', 'INFO'), R('Fentanyl and analogues', 'LC-MS/MS', 'Not detected', 'Not detected')];
    const blend = [R('Identity', 'LC-MS', 'BPC-157, TB-500', 'Report', 'INFO'), R('Purity BPC-157', 'RP-HPLC', '99.12 %', '≥ 98.0 %'), R('Purity TB-500', 'RP-HPLC', '98.61 %', '≥ 98.0 %'),
      R('Content BPC-157', 'RP-HPLC', '5.12 mg/vial', '4.5 – 5.5 mg'), R('Content TB-500', 'RP-HPLC', '4.87 mg/vial', '4.5 – 5.5 mg')].concat(metals);
    const issue = (report, sample = facts) => certs.issueCertificate({ sample, report, isDemo: false, isPublic: true });
    const out = {};
    // report-08: 14 rows, a three-line description and a five-line comment
    out.r14text = issue(base({ rows: core.concat(metals, extra).slice(0, 14),
      description: 'White lyophilised powder in a sealed 3 mL glass vial, grey stopper, silver crimp cap, label printed "Retatrutide 10 mg, lot RT-2411, store at -20 °C". One vial received intact, cold pack still cool on arrival.',
      comments: 'All results within specification. Largest single impurity: 0.12 % (oxidation). The content was determined against a certified reference standard with a five-point calibration. The second vial was taken from the same lot and agrees within 1.6 %. Endotoxin was below the limit of quantification in all replicate wells.' }));
    // report-06, report-n9, report-n10: long values next to the result strip and in its tiles
    out.order40 = issue(base({ title: 'Blend (5 + 5 mg)', order_no: 'Client PO 2026-11-0042 / Lot RT-2411-BX', rows: blend }));
    out.task40 = issue(base({ title: 'Blend (5 + 5 mg)', task_no: '#01973, #01974, #01975, #01976, #01977', rows: blend }));
    out.longtile2 = issue(base({ rows: [core[0], R('Purity', 'RP-HPLC', 'Approximately 99.40 percent by area normalisation at 220 nm', '≥ 98.0 %'), R('Content', 'RP-HPLC', 'Below the limit of quantification of the method', 'Report', 'INFO')].concat(metals) }));
    // report-11: characters the Geist subsets lack
    out.uni2 = issue(base({ title: 'Ψ-peptide α/β (10 mg) — 漢字', rows: [R('Greek capitals', 'Sym', 'Γ Θ Π Λ Ω', 'Report', 'INFO'), R('Signs', 'Sym', 'A ⇒ B, x ≡ y', 'Report', 'INFO'),
      R('Cyrillic', 'Sym', 'Пептид', 'Report', 'INFO'), R('Hieroglyph', 'Sym', 'mark 𓀀', 'Report', 'INFO')], hplc: null }));
    // rv-j-01 / rv-design-01 / report-n6 / rv-design-10: an order sample declared in mg/mL, written from the editor's starting values
    const test = get("SELECT * FROM tests WHERE slug = 'trestolone-enanthate'") || get("SELECT * FROM tests WHERE slug = 'retatrutide'");
    const order = orders.createOrder({ email: '', notes: '', subtotal: test.price_cents, pay: { method: 'crypto', asset: 'USDT', amount: (test.price_cents / 100 - 0.29).toFixed(2), address: 'T-test', network: 'TRC-20' },
      lines: [{ test, addons: [], declared_amount: '100 mg/mL', lot: '', manufacturer: '', line_cents: test.price_cents }] });
    const sample = get('SELECT * FROM order_samples WHERE order_id = ?', order.id);
    const defaults = certs.reportDefaults(sample.id);
    out.labNo2 = get('SELECT lab_no FROM order_samples WHERE id = ?', sample.id).lab_no;
    out.defaultsTask = defaults.task_no;
    out.contentSpec = (defaults.rows.find((r) => r.test === 'Content') || {}).specification;
    out.editorMade = certs.issueCertificate({ sampleId: sample.id, report: { ...defaults, rows: defaults.rows.map((r) => ({ ...r, result: r.result || '96.4 mg/mL' })), analyst: 'Laboratory analyst', hplc }, isPublic: true });
    out.specs = ['10 mg', '100 mg/ml', '20 mg per tablet', '5 mg + 5 mg', '5000 IU'].map((d) => certs.skeletonRows({ declared_amount: d })[2].specification);
    // report-n5: every spelling /track accepts
    const sfx = order.order_no.slice(4);
    const refusals = (over) => certs.validateReport({ ...defaults, rows: core, analyst: 'A', d_ordered: '', d_received: '', d_analysed: '2026-11-12', d_issued: '2026-11-13', ...over }).filter((e) => /order ID/.test(e)).length;
    out.refused = [{ order_no: 'ORD ' + sfx }, { order_no: 'ORD' + sfx }, { order_no: sfx }, { order_no: sfx.toLowerCase() }, { task_no: sfx.slice(0, 3) + '-' + sfx.slice(3) }, { order_no: 'Ref ' + sfx },
      { comments: 'Re-tested for ' + order.order_no + '.' }, { batch: 'ORD ' + sfx }].map(refusals);
    out.accepted = [{ order_no: 'Client PO 2026-11-0042 / Lot RT-2411-BX' }, { order_no: 'PO-2024-07731' }, { task_no: '#01973' }, { comments: 'Largest single impurity: 0.12 % (oxidation).' }].map(refusals);
    out.spaced = issue(base({ order_no: 'ORD ' + sfx, task_no: sfx, rows: core }));
    // content-18: what the seeded comments claim
    out.demoClaims = all('SELECT c.public_id, r.payload FROM certificates c JOIN cert_revisions r ON r.certificate_id = c.id WHERE c.is_demo = 1').map((x) => { const p = JSON.parse(x.payload);
      return { id: x.public_id, claim: /All results within specification/.test(p.comments), mixed: p.results.rows.some((r) => r.outcome !== 'PASS'), no: p.sample.sample_code }; });
    console.log(JSON.stringify(out));`));

  // rv-j-01 / rv-design-01 / report-n6: the laboratory sample number is the sample's identity on the report
  check('rv-design-01: the editor starts the Task field with the laboratory number, not a running number', ids2.defaultsTask === ids2.labNo2 && /^S-[2-9A-HJKMNP-Z]{6}$/.test(ids2.labNo2), `${ids2.defaultsTask} / ${ids2.labNo2}`);
  page = await (await fetch(`${BASE}/verify/${ids2.editorMade}`)).text();
  check('rv-j-01: a report written from the editor shows "Sample no." with the laboratory number', page.includes(`Sample no. <b>${ids2.labNo2}</b>`));
  check('rv-j-01: a Task that repeats the laboratory number is not printed twice', page.includes(`<span hidden data-if="task_no" data-same="${ids2.labNo2}">`));
  j = await json(ids2.editorMade);
  p = JSON.parse(j.signed_payload);
  check('rv-j-01: the printed number is the one signed with the sample', p.sample.sample_code === ids2.labNo2);
  page = await (await fetch(`${BASE}/verify/${ids.r8}`)).text();
  check('report-n6: a report with its own Task shows both the sample number and the Task', page.includes('Sample no. <b>S-TEST01</b>') && page.includes('data-b="task_no">#01973</b>'));
  page = await (await fetch(`${BASE}/verify/VD-DEMO-2025`)).text();
  check('report-n6: the sample reports show a sample number too', /Sample no\. <b>S-[2-9A-HJKMNP-Z]{6}<\/b>/.test(page));
  page = await (await fetch(`${BASE}/verify/${ids.example}`)).text();
  check("report-n6: the example order's report shows its sample number", /Sample no\. <b>S-[2-9A-HJKMNP-Z]{6}<\/b>/.test(page) && !page.includes('ORD-'));
  check('report-n6: every sample report carries a laboratory number', ids2.demoClaims.length >= 11 && ids2.demoClaims.every((d) => /^S-[2-9A-HJKMNP-Z]{6}$/.test(d.no)), JSON.stringify(ids2.demoClaims.map((d) => d.no)));

  // rv-design-10: the content window keeps the declared unit
  check('rv-design-10: a declared 100 mg/mL gives a content specification in mg/mL', ids2.contentSpec === '90.0 – 110.0 mg/mL', ids2.contentSpec);
  check('rv-design-10: mg, mg/mL and mg per tablet keep their unit; a blend or IU gets no window', JSON.stringify(ids2.specs) === JSON.stringify(['9.0 – 11.0 mg', '90.0 – 110.0 mg/ml', '18.0 – 22.0 mg per tablet', '', '']), JSON.stringify(ids2.specs));

  // report-n5: the order ID in any spelling /track accepts
  check('report-n5: publishing refuses ORD XXXXX, ORDXXXXX, the bare five characters and the ID inside other fields', ids2.refused.every((n) => n === 1), JSON.stringify(ids2.refused));
  check('report-n5: client references and plain text are not mistaken for an order ID', ids2.accepted.every((n) => n === 0), JSON.stringify(ids2.accepted));
  j = await json(ids2.spaced);
  p = JSON.parse(j.signed_payload);
  check('report-n5: a spaced or bare order ID handed in by a script is left out of the signed data', p.numbers.order === '' && p.numbers.task === '', JSON.stringify(p.numbers));

  // content-18: seeded comments
  check('content-18: no seeded comment claims "All results within specification" next to an INFO or FAIL row', ids2.demoClaims.every((d) => !(d.claim && d.mixed)) && ids2.demoClaims.some((d) => d.mixed && !d.claim), JSON.stringify(ids2.demoClaims.filter((d) => d.claim && d.mixed)));

  // rv-j-06: a company name that ends in a full stop
  await lab(`require('./src/db').setSetting('company_name', 'Testlab Example B.V.');`);
  page = (await (await fetch(`${BASE}/verify/${ids.r8}`)).text()).replace(/\s+/g, ' ');
  check('rv-j-06: the legal line of the page has one full stop after "B.V."', page.includes('Testlab Example B.V. Issued for research') && !page.includes('B.V..'));
  if (HAS_POPPLER) {
    const legal = pdfText(await pdfOf(`/verify/${ids.r8}/certificate.pdf`)).replace(/\s+/g, ' ');
    check('rv-j-06: the legal line of the PDF has one full stop after "B.V."', legal.includes('Testlab Example B.V. Issued for research') && !legal.includes('B.V..'));
  }
  await lab(`require('./src/db').setSetting('company_name', '');`);

  if (!HAS_POPPLER) skip('second-round PDF checks (pdftotext / pdfinfo are not installed)');
  else {
    let file = await pdfOf(`/verify/${ids2.editorMade}/certificate.pdf`);
    let text = pdfText(file);
    check('rv-j-01: the PDF shows "Sample no." with the laboratory number and no repeated Task', text.includes(`Sample no. ${ids2.labNo2}`) && !/Task\s/.test(text), text.slice(0, 400));
    check('rv-design-10: the PDF prints the content specification in mg/mL', text.includes('90.0 – 110.0 mg/mL'));
    for (const k of ['r14text', 'order40', 'task40', 'longtile2', 'uni2', 'editorMade']) check(`the second-round ${k} PDF is one A4 page`, pdfPages(await pdfOf(`/verify/${ids2[k]}/certificate.pdf`)) === 1);
    for (const [k, last] of [['order40', 'RT-2411-BX'], ['task40', '#01977']]) {
      const words = pdfWords(await pdfOf(`/verify/${ids2[k]}/certificate.pdf`));
      const strip = words.find((w) => w.w === 'RESULT'), end = words.find((w) => w.w === last);
      const left = strip ? strip.x0 - 13 : 0;                        // the strip's edge: its label sits 13 pt inside
      const under = strip ? words.filter((w) => w.y1 > strip.y0 - 12 && w.y0 < strip.y0 + 36 && w.x0 < left && w.x1 > left - 1) : [];
      check(`report-06: a 40-character ${k === 'order40' ? 'Order' : 'Task'} value wraps left of the result strip in the PDF`, !!strip && !!end && !under.length && end.x1 < left, JSON.stringify({ strip, end, under }));
    }
    text = pdfText(await pdfOf(`/verify/${ids2.longtile2}/certificate.pdf`));
    check('report-n10: the PDF keeps the Content tile when both headline values are long', /PURITY/.test(text) && /CONTENT/.test(text) && text.includes('Approximately'), text.slice(0, 300));
    text = pdfText(await pdfOf(`/verify/${ids2.uni2}/certificate.pdf`));
    if (DEJAVU) check('report-11: Greek capitals and a double arrow are drawn from the system font, never "?"', text.includes('Γ Θ Π Λ Ω') && text.includes('A ⇒ B, x ≡ y') && !text.includes('?'), text.slice(0, 600));
    else check('report-11: Greek capitals and a double arrow are written out, never "?"', text.includes('Gamma Theta Pi') && text.includes('A => B') && !text.includes('?'), text.slice(0, 600));
    check('report-11: Cyrillic is set from a bundled Geist subset', text.includes('Пептид'));
    check('report-11: a character no font has is written as its code with a note, and CJK is drawn or coded', text.includes('[U+13000]') && /written as their Unicode code/.test(text.replace(/\s+/g, ' ')) && (text.includes('漢字') || text.includes('[U+6F22]')));
  }

  if (!playwright) skip('second-round browser checks (Playwright is not installed)');
  else {
    const browser = await playwright.chromium.launch();
    try {
      const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
      const wide = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
      const open = async (pg, id) => { await pg.goto(`${BASE}/verify/${id}`, { waitUntil: 'load' }); await pg.evaluate(() => document.fonts.ready.then(() => true)); };
      // report-n9: a long single word stays inside its tile on a phone
      await open(phone, ids2.longtile2);
      let t = await phone.evaluate(() => [...document.querySelectorAll('.verdict > div:not([hidden])')].map((tile) => {
        const b = tile.querySelector('b'), range = document.createRange(); range.selectNodeContents(b);
        const right = Math.max(...[...range.getClientRects()].map((r) => r.right));
        return Math.round(tile.getBoundingClientRect().right - parseFloat(getComputedStyle(tile).paddingRight) - right);
      }));
      check('report-n9: every headline value stays inside its tile at 390 px', t.length === 3 && t.every((gap) => gap >= -0.5), JSON.stringify(t));
      // report-n13: the small text on the sheet reaches 4.5:1 (the verdict on a phone is large bold text)
      const contrast = (pg) => pg.evaluate(() => {
        const rgb = (c) => c.match(/[\d.]+/g).map(Number);
        const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const on = (fg, bg) => { const a = fg[3] ?? 1; return fg.slice(0, 3).map((v, i) => v * a + bg[i] * (1 - a)); };
        const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
        const box = rgb(getComputedStyle(document.querySelector('.vbox')).backgroundColor);
        const lbl = getComputedStyle(document.querySelector('.vbox .lbl')), pass = getComputedStyle(document.querySelector('.vbox b')), sig = getComputedStyle(document.querySelector('.sigok'));
        return { label: ratio(on(rgb(lbl.color), box), box), pass: ratio(on(rgb(pass.color), box), box), passBold: Number(pass.fontWeight) >= 700, passPx: parseFloat(pass.fontSize), sig: ratio(on(rgb(sig.color), [255, 255, 255]), [255, 255, 255]), box: box.join(',') };
      });
      for (const [pg, w] of [[phone, 390], [wide, 1440]]) {
        await open(pg, 'VD-DEMO-2025');
        t = await contrast(pg);
        check(`report-n13: the "Result" label and the signature line reach 4.5:1 at ${w} px, on the unchanged green`, t.label >= 4.5 && t.sig >= 4.5 && t.box === '61,137,87', JSON.stringify(t));
        check(`report-n13: the verdict is large text where it is below 4.5:1 at ${w} px`, t.pass >= 4.5 || t.passPx >= 24 || (t.passPx >= 18.66 && t.passBold), JSON.stringify(t));
      }
      const html = await (await fetch(`${BASE}/verify/${ids2.r14text}`)).text();
      check('the report page loads the new doc.css', /doc\.css\?v=52/.test(html));
      if (HAS_POPPLER) {
        // report-08: the browser print of a 14-row report with a longer description and comment is one A4 page
        const printed = await browser.newPage();
        for (const k of ['r14text', 'order40', 'longtile2']) {
          await printed.goto(`${BASE}/verify/${ids2[k]}`, { waitUntil: 'load' });
          await printed.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
          await printed.emulateMedia({ media: 'print' });
          const file = path.join(DATA, `print2-${k}.pdf`);
          await printed.pdf({ path: file, format: 'A4', preferCSSPageSize: true, printBackground: true });
          check(`report-08: printing the ${k} report from the browser takes one A4 page`, pdfPages(file) === 1, String(pdfPages(file)));
          await printed.emulateMedia({ media: 'screen' });
        }
      }
    } finally { await browser.close(); }
  }

  // ==== third round: ordinary words, old sample data, the laboratory number on receipt, fonts in the PDF ====
  const ids3 = JSON.parse(await lab(`
    const certs = require('./src/certs'); const orders = require('./src/orders'); const { get } = require('./src/db');
    const R = (test, method, result, specification, outcome = 'INFO') => ({ test, method, result, specification, outcome });
    const facts = { substance: 'Test', test: 'Test', mol_weight: null, declared_amount: '10 mg', lot: 'L-1', manufacturer: '', sample_code: 'S-TEST03', received_on: '2026-11-10', analysed_on: '2026-11-12' };
    const base = (over = {}) => ({ title: 'Test (10 mg)', order_no: '', task_no: '', d_ordered: '2026-11-05', d_received: '2026-11-10', d_analysed: '2026-11-12', d_issued: '2026-11-13', client: 'Private customer',
      substance: 'Test', declared_amount: '10 mg', sample: 'Test (10 mg)', manufacturer: '', batch: 'B-1', description: '', requested: 'Identity.', comments: '', analyst: 'Analyst', analyst_role: 'Lab', hplc: null,
      rows: [R('Identity', 'LC-MS', 'Confirmed', 'Report')], ...over });
    const out = {};
    // reg-1: words that start with "ord" are not order IDs; real spellings still are
    const test = get("SELECT * FROM tests WHERE slug = 'retatrutide'");
    const place = (orderNo = '') => orders.createOrder({ email: '', notes: '', subtotal: test.price_cents, orderNo, pay: { method: 'crypto', asset: 'USDT', amount: (test.price_cents / 100 - Math.random()).toFixed(2), address: 'T-test', network: 'TRC-20' },
      lines: [{ test, addons: [], declared_amount: '10 mg', lot: '', manufacturer: '', line_cents: test.price_cents }, { test, addons: [], declared_amount: '10 mg', lot: '', manufacturer: '', line_cents: test.price_cents }] });
    const order = place();
    const sfx = order.order_no.slice(4);
    const words = ['ordinary', 'ordering', 'Ordnance', 'Ordnung', 'Stored in the ordinary way before analysis.', 'Ordering of peaks follows retention time.', 'Ordinary saline control (10 mg)', 'ORDINAL', 'Ordered by retention time'];
    out.words = words.map((w) => certs.holdsOrderId(w));
    const sample = get('SELECT * FROM order_samples WHERE order_id = ? ORDER BY id', order.id);
    const defaults = certs.reportDefaults(sample.id);
    const refusals = (over) => certs.validateReport({ ...defaults, rows: [R('Identity', 'LC-MS', 'Confirmed', 'Report')], analyst: 'A', d_ordered: '', d_received: '', d_analysed: '2026-11-12', d_issued: '2026-11-13', ...over }).filter((e) => /order ID/.test(e)).length;
    out.publishWords = [{ comments: 'Stored in the ordinary way before analysis.' }, { comments: 'Ordering of peaks follows retention time.' }, { title: 'Ordinary saline control (10 mg)' }, { task_no: 'Ordnance batch 4' }, { order_no: 'Ordnung 12' }].map(refusals);
    // with a separator always; written together only when the order exists (so "Ordnance" is refused once ORD-NANCE exists)
    out.spellings = { separated: certs.holdsOrderId('ORD-7VYK7'), spaced: certs.holdsOrderId('ORD 7VYK7'), togetherUnknown: certs.holdsOrderId('ORD7VYK7'), togetherKnown: certs.holdsOrderId('ORD' + sfx), bareKnown: certs.holdsOrderId(sfx) };
    place('ORD-NANCE');
    out.ordnanceWhenOrderExists = certs.holdsOrderId('Ordnance');
    // reg-2: sample data seeded by an older version (sample code SAMPLE-01, Task #S-0001)
    out.legacy = certs.issueCertificate({ sample: { ...facts, sample_code: 'SAMPLE-01' }, report: base({ task_no: '#S-0001' }), isDemo: true, isPublic: false });
    out.legacyModel = (({ sample_no, task_no }) => ({ sample_no, task_no }))(certs.sheetModel(JSON.parse(get('SELECT r.payload FROM cert_revisions r JOIN certificates c ON c.id = r.certificate_id WHERE c.public_id = ?', out.legacy).payload)));
    // rv-j-01: every sample gets its laboratory number when the order is marked received, also when that step is skipped
    const lab = (o) => get("SELECT GROUP_CONCAT(lab_no, ',') AS l FROM order_samples WHERE order_id = ?", o.id).l.split(',');
    const o1 = place();
    orders.applyStatus(o1.id, 'paid', { actor: 'test' });
    out.labPaid = lab(o1);
    orders.applyStatus(o1.id, 'received', { actor: 'test' });
    out.labReceived = lab(o1);
    out.labKept = (orders.applyStatus(o1.id, 'in_analysis', { actor: 'test' }), lab(o1));
    out.labReport = certs.reportDefaults(get('SELECT id FROM order_samples WHERE order_id = ? ORDER BY id', o1.id).id).task_no;
    const o2 = place();
    orders.applyStatus(o2.id, 'paid', { actor: 'test' }); orders.applyStatus(o2.id, 'in_analysis', { actor: 'test' });
    out.labSkipped = lab(o2);
    // report-11: Greek words, set in one face or written out throughout
    out.greek = certs.issueCertificate({ sample: facts, report: base({ title: 'Ψ-peptide α/β (10 mg)', sample: 'Ελληνικά δείγμα (10 mg)', comments: 'Ελληνικά: λευκή σκόνη.',
      rows: [R('Identity', 'LC-MS (ESI⁺)', '[M+2H]²⁺ 356.7 m/z', 'Report'), R('Omega-3 (ω-3)', 'GC', '12 % κ', 'σ < 1'), R('Signs', 'Sym', 'A ⇒ B, x ≡ y', 'Report'), R('CJK', 'Sym', '漢字', 'Report')] }), isPublic: false });
    console.log(JSON.stringify(out));`));

  check('reg-1: "ordinary", "ordering", "Ordnance", "Ordnung" and other words are not taken for an order ID', ids3.words.every((x) => x === false), JSON.stringify(ids3.words));
  check('reg-1: comments, a title and Task / Order values with such words publish', ids3.publishWords.every((n) => n === 0), JSON.stringify(ids3.publishWords));
  check('reg-1: ORD with a separator is refused always, written together or bare only when the order exists', ids3.spellings.separated && ids3.spellings.spaced && !ids3.spellings.togetherUnknown && ids3.spellings.togetherKnown && ids3.spellings.bareKnown, JSON.stringify(ids3.spellings));
  check('reg-1: a word that spells an existing order ID (ORD-NANCE) is refused', ids3.ordnanceWhenOrderExists === true);
  check('reg-2: an old sample code SAMPLE-01 is not printed as the sample number; its Task is', ids3.legacyModel.sample_no === '' && ids3.legacyModel.task_no === '#S-0001', JSON.stringify(ids3.legacyModel));
  page = await (await fetch(`${BASE}/verify/${ids3.legacy}`)).text();
  const idsLine = (page.match(/<p class="ids">[\s\S]*?<\/p>/) || [''])[0];
  check('reg-2: the page of an old sample report shows one identifier: its Task', !page.includes('SAMPLE-01') && idsLine.includes('data-b="task_no">#S-0001</b>') && !idsLine.includes('Sample no.'), idsLine);
  check('rv-j-01: no laboratory number before the sample is received', ids3.labPaid.every((x) => x === ''), JSON.stringify(ids3.labPaid));
  check('rv-j-01: marking the order received gives every sample its laboratory number', ids3.labReceived.length === 2 && ids3.labReceived.every((x) => /^S-[2-9A-HJKMNP-Z]{6}$/.test(x)) && ids3.labReceived[0] !== ids3.labReceived[1], JSON.stringify(ids3.labReceived));
  check('rv-j-01: the number stays with the sample and starts the report', JSON.stringify(ids3.labKept) === JSON.stringify(ids3.labReceived) && ids3.labReport === ids3.labReceived[0], `${ids3.labKept} / ${ids3.labReport}`);
  check('rv-j-01: an order moved from paid straight to in analysis gets its numbers too', /^S-[2-9A-HJKMNP-Z]{6}$/.test(ids3.labSkipped[0]), JSON.stringify(ids3.labSkipped));
  const dockerfile = readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8'), readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  check('report-11: the Docker image installs DejaVu and WenQuanYi for the PDF and cleans the apt lists', /apt-get install -y --no-install-recommends fonts-dejavu-core fonts-wqy-zenhei && rm -rf \/var\/lib\/apt\/lists\/\*/.test(dockerfile)
    && dockerfile.indexOf('fonts-dejavu-core') < dockerfile.indexOf('USER node'));
  check('report-11 / reg-2: the README names the system fonts of the PDF and how to renew old sample data', /The PDF is set in Geist\. For the scripts Geist lacks it uses system fonts/.test(readme) && /SAMPLE-01/.test(readme) && /npm run seed/.test(readme));
  if (!HAS_POPPLER) skip('third-round PDF checks (pdftotext / pdfinfo are not installed)');
  else {
    let text = pdfText(await pdfOf(`/verify/${ids3.legacy}/certificate.pdf`));
    check('reg-2: the PDF of an old sample report prints its Task and no SAMPLE-01', text.includes('Task #S-0001') && !text.includes('SAMPLE-01') && !text.includes('Sample no.'), text.slice(0, 300));
    // the same report as a server without system fonts draws it (the Docker image before this version)
    const bare = async (id) => {
      const file = path.join(DATA, `bare-${fileNo++}.pdf`);
      await lab(`const fs = require('fs'); const real = fs.existsSync; fs.existsSync = (p) => !String(p).startsWith('/usr/share/fonts') && real(p);
        const certs = require('./src/certs'); const pdf = require('./src/pdf'); const c = certs.loadCertificate(${JSON.stringify(id)});
        const doc = pdf.certificatePdf({ rev: c.current, cert: c.cert, latest: c.current.rev }); const chunks = []; doc.on('data', (d) => chunks.push(d));
        await new Promise((r) => doc.on('end', r)); fs.writeFileSync(${JSON.stringify(file)}, Buffer.concat(chunks));`);
      return file;
    };
    const noFonts = pdfText(await bare(ids3.greek)).replace(/[ \t]+/g, ' ');
    check('report-11: without system fonts a Greek word is written out letter by letter, never half Greek', noFonts.includes('Epsilonlambdalambdaetanuiotakappaalpha') && noFonts.includes('deltaepsiloniotagammaµalpha') && noFonts.includes('Psi-peptide alpha/beta') && !/eta[Ͱ-Ͽ]|[Ͱ-Ͽ]eta/.test(noFonts) && !noFonts.includes('[U+03'), noFonts.slice(0, 900));
    check('report-11: without system fonts signs are written out or coded with the footer note, never "?"', noFonts.includes('A => B, x [U+2261] y') && noFonts.includes('[U+6F22][U+5B57]') && /written as their Unicode code/.test(noFonts.replace(/\s+/g, ' ')) && !noFonts.includes('?'));
    if (DEJAVU) {
      const file = await pdfOf(`/verify/${ids3.greek}/certificate.pdf`);
      text = pdfText(file);
      check('report-11: with the system fonts a Greek word is set in Greek letters throughout', text.includes('Ελληνικά δείγμα (10 mg)') && text.includes('Ελληνικά: λευκή σκόνη.') && text.includes('Ψ-peptide α/β (10 mg)') && !/Ελλeta|etanu|kappa/.test(text), text.slice(0, 900));
      check('report-11: with the system fonts ≡ and CJK are drawn, and no character needs a code', text.includes('A ⇒ B, x ≡ y') && text.includes('漢字') && !text.includes('[U+') && !/written as their Unicode code/.test(text.replace(/\s+/g, ' ')));
      check('report-11: the PDF of that report is one A4 page', pdfPages(file) === 1);
      if (has('pdffonts')) {
        const fonts = execFileSync('pdffonts', [file]).toString();
        check('report-11: Greek in the bold title is set in DejaVu Sans Bold, the rest in DejaVu Sans', /DejaVuSans-Bold/.test(fonts) && /DejaVuSans\s/.test(fonts), fonts);
      }
    } else skip('report-11 checks with DejaVu Sans (the system has no /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf)');
  }

  // ==== fourth round: a draft has no verdict before its first result (f4-13), units in the PDF title and the example form (f4-15) ====
  const f4 = JSON.parse(await lab(`
    const certs = require('./src/certs'); const pdf = require('./src/pdf'); const fs = require('fs');
    const R = (test, method, result, specification, outcome = 'PASS') => ({ test, method, result, specification, outcome });
    const facts = { substance: 'Tirzepatide', test: 'Tirzepatide', mol_weight: 4813.45, declared_amount: '100 mg/mL', lot: '', manufacturer: '', sample_code: 'S-TEST04', received_on: '2026-11-10', analysed_on: '2026-11-12' };
    const report = (rows, over = {}) => ({ title: 'Tirzepatide (100 mg/mL)', order_no: '', task_no: '', d_ordered: '', d_received: '2026-11-10', d_analysed: '2026-11-12', d_issued: '2026-11-13', client: 'Private customer',
      substance: 'Tirzepatide', declared_amount: '100 mg/mL', sample: 'Tirzepatide (100 mg/mL)', manufacturer: '', batch: '', description: '', requested: 'Tirzepatide test.', comments: '', analyst: 'A', analyst_role: 'Lab', hplc: null, rows, ...over });
    const view = (rows, opts) => certs.sheetView(certs.buildPayload({ publicId: 'VD-F4TEST-0001', revision: 1, prevHash: null, issuedAt: new Date().toISOString(), isDemo: false, changeNote: '', facts, report: report(rows) }), opts);
    const pick = (v) => ({ overall: v.overall, title: v.verdict_title, text: v.verdict_text, fails: v.fails, entered: v.entered, outcomes: v.rows.map((r) => r.outcome) });
    const empty = [R('Identity', 'LC-MS', '', '4813.45 ± 1 Da'), R('Purity', 'RP-HPLC', '', '≥ 98.0 %'), R('Content', 'RP-HPLC', '', '90.0 – 110.0 mg/mL', 'FAIL')];
    const one = [R('Identity', 'LC-MS', '', '4813.45 ± 1 Da', 'FAIL'), R('Purity', 'RP-HPLC', '99.20 %', '≥ 98.0 %'), R('Content', 'RP-HPLC', '', '90.0 – 110.0 mg/mL')];
    const full = [R('Identity', 'LC-MS', 'Tirzepatide, 4813.5 Da', '4813.45 ± 1 Da'), R('Purity', 'RP-HPLC', '99.20 %', '≥ 98.0 %'), R('Content', 'RP-HPLC', '102.96 mg/mL', '90.0 – 110.0 mg/mL', 'FAIL')];
    const out = { empty: pick(view(empty, { draft: true })), one: pick(view(one, { draft: true })), full: pick(view(full, { draft: true })), published: pick(view(full, {})) };
    const write = (v, file) => new Promise((resolve) => { const doc = pdf.reportPdf(v); const chunks = []; doc.on('data', (d) => chunks.push(d)); doc.on('end', () => { fs.writeFileSync(file, Buffer.concat(chunks)); resolve(); }); });
    out.emptyPdf = ${JSON.stringify(path.join(DATA, 'f4-empty.pdf'))}; out.fullPdf = ${JSON.stringify(path.join(DATA, 'f4-full.pdf'))};
    await write(view(empty, { draft: true }), out.emptyPdf);
    await write(view(full, { draft: true }), out.fullPdf);
    out.forms = ['100 mg/mL', '100 mg per mL', '20 mg per tablet', '10 mg'].map((d) => certs.sampleReport({ substance: 'Tirzepatide', test: 'Tirzepatide', mol_weight: 4813.45, declared_amount: d }, 'f4:' + d).description);
    console.log(JSON.stringify(out));`));
  check('f4-13: a draft without any result has no verdict: "Pending", no outcome marks, no fail counted', f4.empty.overall === 'PENDING' && f4.empty.title === 'Pending' && f4.empty.text === 'No results entered yet.' && f4.empty.fails === 0 && f4.empty.outcomes.every((o) => o === ''), JSON.stringify(f4.empty));
  check('f4-13: a draft judges only the rows with a result', f4.one.overall === 'PASS' && f4.one.fails === 0 && f4.one.entered === 1 && JSON.stringify(f4.one.outcomes) === '["","PASS",""]', JSON.stringify(f4.one));
  check('f4-13: a complete draft and a published report keep their verdict', f4.full.overall === 'FAIL' && f4.full.fails === 1 && f4.published.overall === 'FAIL' && f4.published.title === 'FAIL' && JSON.stringify(f4.published.outcomes) === '["PASS","PASS","FAIL"]', JSON.stringify([f4.full, f4.published]));
  check('f4-15: the example description follows the declared form (solution per mL, tablets per tablet, powder otherwise)', /solution/.test(f4.forms[0]) && /solution/.test(f4.forms[1]) && /tablets/i.test(f4.forms[2]) && /lyophilised powder/.test(f4.forms[3])
    && !/powder/.test(f4.forms[0]) && !/powder/.test(f4.forms[2]), JSON.stringify(f4.forms));
  if (!HAS_POPPLER) skip('fourth-round PDF checks (pdftotext / pdfinfo are not installed)');
  else {
    const emptyText = pdfText(f4.emptyPdf);
    check('f4-13: the PDF of a draft without results says "Pending" and shows no PASS or FAIL', /RESULT[\s\S]*Pending/.test(emptyText) && !/\bPASS\b|\bFAIL\b/.test(emptyText) && pdfPages(f4.emptyPdf) === 1, emptyText.slice(0, 600));
    // the title, set large next to a wide strip, wraps before "(100 mg/mL)" and never inside it
    const big = pdfWords(f4.fullPdf).filter((w) => w.y1 - w.y0 > 12);
    const open = big.find((w) => w.w === '(100'), unit = big.find((w) => w.w === 'mg/mL)');
    check('f4-15: the PDF title keeps "(100 mg/mL)" on one line', !!open && !!unit && Math.abs(open.y0 - unit.y0) < 1 && !big.some((w) => w.w === 'mg/' || w.w === 'mL)'), JSON.stringify(big.map((w) => [w.w, Math.round(w.y0)])));
    const title = big.find((w) => w.w === 'Tirzepatide');
    check('f4-15: here the title needs two lines, so the bracket moves down as a whole', !!title && !!open && open.y0 > title.y0 + 5, JSON.stringify(big.map((w) => [w.w, Math.round(w.y0)])));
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
