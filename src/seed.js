'use strict';
// Seeds the test catalog, the add-ons and a handful of SAMPLE reports so every flow works from the first boot.
const { get, all, run, tx, now, setSetting, setting } = require('./db');
const { slugify, mulberry32, seedFrom, hashPassword } = require('./util');
const config = require('./config');
const catalog = require('./catalog');
const certs = require('./certs');
const orders = require('./orders');
const store = require('./store');
const mail = require('./mail');

const day = 86400000;
const isoDay = (d) => d.toISOString().slice(0, 10);

function seedCatalog() {
  tx(() => {
    catalog.categories.forEach((c, i) => run('INSERT OR IGNORE INTO categories (slug, name, blurb, sort) VALUES (?,?,?,?)', c.slug, c.name, c.blurb, i));
    catalog.tests.forEach((t, i) => {
      const slug = t.slug || slugify(t.name);
      if (get('SELECT 1 AS x FROM tests WHERE slug = ?', slug)) return;
      const cat = get('SELECT id FROM categories WHERE slug = ?', t.category);
      const d = catalog.describe(t);
      run(`INSERT INTO tests (slug, name, category_id, kind, cas, formula, mol_weight, aka, summary, description, method, detection_limit, sample_requirement, price_cents, turnaround_days, active, sort, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`,
        slug, t.name, cat.id, t.kind, t.cas || '', t.formula || '', t.mw ?? null, t.aka || '', t.summary, d.description, d.method, d.detection_limit, d.sample_requirement, t.price, d.turnaround_days, i, now());
    });
    catalog.addons.forEach((a) => run('INSERT OR IGNORE INTO addons (slug, name, description, price_cents, active, sort) VALUES (?,?,?,?,1,?)', a.slug, a.name, a.description, a.price, a.sort));
  });
}

// Sample reports: example data, flagged as such, listed on the public results page. Each one is written
// out by hand so that its rows, summary, comment and chromatogram agree with each other.
const P = 'PASS', F = 'FAIL', I = 'INFO';
const R = (test, method, result, specification, outcome = P) => ({ test, method, result, specification, outcome });
const METALS = [R('Arsenic (As)', 'ICP-MS', 'Not detected', '≤ 1.5 ppm'), R('Cadmium (Cd)', 'ICP-MS', 'Not detected', '≤ 0.5 ppm'), R('Lead (Pb)', 'ICP-MS', 'Not detected', '≤ 1.0 ppm'), R('Mercury (Hg)', 'ICP-MS', 'Not detected', '≤ 0.5 ppm')];
const VIAL = 'White lyophilised powder in a sealed 3 mL glass vial, grey stopper, silver crimp cap. One vial received.';
// Identity, purity and content of one declared compound. `mass` is the observed mass, `spec` the content window.
const core = (name, mw, mass, purity, content, spec, unit = 'mg') => [
  R('Identity', 'LC-MS', `${name}, ${mass.toFixed(1)} Da`, `${mw.toFixed(2)} ± 1 Da`),
  R('Purity', 'RP-HPLC', `${purity.toFixed(2)} %`, '≥ 98.0 %', purity >= 98 ? P : F),
  R('Content', 'RP-HPLC', `${content.toFixed(2)} ${unit}`, `${spec[0].toFixed(1)} – ${spec[1].toFixed(1)} ${unit}`, content >= spec[0] && content <= spec[1] ? P : F),
];
const DEMOS = [
  { slug: 'retatrutide', amount: '10 mg', fixed: 'DEMO-2025', purity: 99.70, requested: 'Retatrutide test, Heavy metals (As / Cd / Pb / Hg), Endotoxin (LAL).',
    rows: (t) => core(t.name, t.mol_weight, 4731.4, 99.70, 10.32, [9, 11]).concat(METALS, [R('Endotoxin', 'LAL', '< 0.05 EU/mg', '< 5.0 EU/mg')]) },
  { slug: 'bpc-157', amount: '10 mg', purity: 99.21, rows: (t) => core(t.name, t.mol_weight, 1419.6, 99.21, 9.84, [9, 11]) },
  { slug: 'tirzepatide', amount: '15 mg', purity: 99.05, requested: 'Tirzepatide test, Endotoxin (LAL), Sterility testing.',
    rows: (t) => core(t.name, t.mol_weight, 4813.5, 99.05, 15.21, [13.5, 16.5]).concat([R('Endotoxin', 'LAL', '0.12 EU/mg', '< 5.0 EU/mg'), R('Sterility', 'Membrane filtration', 'No growth', 'No growth, 14 days')]) },
  { slug: 'semaglutide', amount: '5 mg', purity: 98.42, rows: (t) => core(t.name, t.mol_weight, 4113.6, 98.42, 3.61, [4.5, 5.5]),
    comment: 'The vial contains 3.61 mg of semaglutide, 72 % of the declared 5 mg, which is below the accepted range. Identity and purity are within specification.' },
  { slug: 'bpc-157-plus-tb-500', amount: '5 mg + 5 mg', title: 'BPC-157 + TB-500 blend (5 mg + 5 mg)', requested: 'BPC-157 + TB-500 test: each component identified and quantified.',
    rows: () => [
      R('Identity, BPC-157', 'LC-MS', '1419.5 Da', '1419.53 ± 1 Da'), R('Identity, TB-500', 'LC-MS', '4963.6 Da', '4963.44 ± 1 Da'),
      R('Purity, BPC-157', 'RP-HPLC', '99.12 %', '≥ 98.0 %'), R('Purity, TB-500', 'RP-HPLC', '98.61 %', '≥ 98.0 %'),
      R('Content, BPC-157', 'RP-HPLC', '5.12 mg', '4.5 – 5.5 mg'), R('Content, TB-500', 'RP-HPLC', '4.87 mg', '4.5 – 5.5 mg'),
    ],
    peaks: [{ rt: 6.84, area_pct: 50.72, name: 'BPC-157' }, { rt: 11.37, area_pct: 48.11, name: 'TB-500' }, { rt: 7.31, area_pct: 0.45, name: 'BPC-157 related (deamidation)' }, { rt: 10.92, area_pct: 0.72, name: 'TB-500 related (oxidation)' }],
    comment: 'Both declared peptides are present and each is within its content range. Purity is stated per component, as the share of that component and its own related peaks.' },
  { slug: 'glp-1-blind-test', amount: '', title: 'GLP-1 blind test', substance: 'GLP-1 blind test', sampleLine: 'Unlabelled vial, white lyophilised powder', purity: 98.87, peakName: 'Tirzepatide',
    requested: 'GLP-1 Blind Test: identify the peptide in the vial, then quantify it.',
    rows: () => [R('Identity', 'LC-MS', 'Tirzepatide, 4813.6 Da', 'Library match, ± 1 Da'), R('Purity', 'RP-HPLC', '98.87 %', 'Report', I), R('Content', 'RP-HPLC', '9.64 mg', 'Report', I)],
    comment: 'The vial contains tirzepatide. Nothing was declared for this sample, so purity and content are reported without a specification.' },
  { slug: 'ipamorelin', amount: '5 mg', purity: 99.34, requested: 'Ipamorelin test, LC-MS contamination screening, TFA analysis.',
    rows: (t) => core(t.name, t.mol_weight, 711.9, 99.34, 5.08, [4.5, 5.5]).concat([R('MS purity', 'LC-MS (TIC)', '99.10 %', 'Report', I), R('TFA content', 'Ion chromatography', '8.4 % w/w', 'Report', I)]) },
  { slug: 'ghk-cu', amount: '50 mg', purity: 98.96, description: 'Blue lyophilised powder in a sealed 3 mL glass vial, grey stopper, blue flip-off cap. One vial received.',
    rows: (t) => core(t.name, t.mol_weight, t.mol_weight + 0.1, 98.96, 51.3, [45, 55]) },
  { slug: 'tesamorelin', amount: '10 mg', purity: 98.73, requested: 'Tesamorelin test, Heavy metals (As / Cd / Pb / Hg).',
    rows: (t) => core(t.name, t.mol_weight, 5135.7, 98.73, 9.42, [9, 11]).concat(METALS) },
  { slug: 'gw-501516', amount: '10 mg per capsule', purity: 99.48, wavelength: 254, sampleLine: 'GW-501516 capsules, declared 10 mg per capsule',
    description: 'White opaque hard capsules in a sealed bottle. Two capsules received; contents pooled for analysis.',
    rows: (t) => core(t.name, t.mol_weight, 453.6, 99.48, 9.71, [9, 11], 'mg/capsule') },
  { slug: 'trestolone-enanthate', amount: '100 mg/mL', purity: 99.02, wavelength: 245, sampleLine: 'Trestolone enanthate in oil, declared 100 mg/mL',
    description: 'Clear, pale yellow oil in a sealed 10 mL multi-dose vial. One vial received; 1 mL taken for analysis.',
    rows: (t) => core(t.name, t.mol_weight, 400.7, 99.02, 96.4, [90, 110], 'mg/mL') },
  { slug: 'tadalafil', amount: '20 mg per tablet', purity: 99.63, wavelength: 285, sampleLine: 'Tadalafil tablets, declared 20 mg per tablet',
    description: 'Yellow film-coated tablets in a blister. Two tablets received; both ground and pooled for analysis.',
    rows: (t) => core(t.name, t.mol_weight, 389.5, 99.63, 19.6, [18, 22], 'mg/tablet') },
];
function seedSampleCertificates() {
  if (get('SELECT 1 AS x FROM certificates WHERE is_demo = 1 LIMIT 1')) return 0;
  const prefix = setting('cert_prefix') || config.CERT_PREFIX;
  const brand = setting('brand_name') || config.BRAND_NAME;
  let made = 0;
  DEMOS.forEach((d, i) => {
    const t = get('SELECT * FROM tests WHERE slug = ?', d.slug);
    if (!t) return;
    const rnd = mulberry32(seedFrom('demo:' + d.slug));
    const analysed = new Date(Date.now() - (3 + i * 4 + Math.floor(rnd() * 3)) * day);
    const received = new Date(analysed.getTime() - (2 + Math.floor(rnd() * 3)) * day);
    const ordered = new Date(received.getTime() - (3 + Math.floor(rnd() * 5)) * day);
    const issuedAt = new Date(analysed.getTime() + (0.4 + rnd()) * day);
    const lot = `LOT-${String(1000 + Math.floor(rnd() * 9000))}`;
    const substance = d.substance || t.name;
    const facts = {
      substance, test: t.name, cas: t.cas, formula: t.formula, mol_weight: t.mol_weight, declared_amount: d.amount, lot, manufacturer: '',
      sample_code: `SAMPLE-${String(i + 1).padStart(2, '0')}`, order_ref: '', received_on: isoDay(received), analysed_on: isoDay(analysed),
    };
    const rows = d.rows(t);
    const peaks = d.peaks || certs.samplePeaks(d.peakName || t.name, d.purity, 'demo:' + d.slug);
    const minor = peaks.filter((p) => p.area_pct < 5).sort((a, b) => b.area_pct - a.area_pct)[0];
    const fails = rows.filter((r) => r.outcome === F).length;
    const title = d.title || certs.titleFor(facts);
    certs.issueCertificate({
      sample: facts, isDemo: true, isPublic: true,
      publicId: d.fixed ? `${prefix}-${d.fixed}` : undefined,
      issuedAt: issuedAt.toISOString(),
      report: {
        title, order_no: '', task_no: `#S-${String(i + 1).padStart(4, '0')}`,
        d_ordered: isoDay(ordered), d_received: isoDay(received), d_analysed: isoDay(analysed), d_issued: isoDay(issuedAt),
        client: certs.DEFAULT_CLIENT, substance, declared_amount: d.amount, sample: d.sampleLine || `${title}, lyophilised powder`, manufacturer: '', batch: lot,
        description: d.description || VIAL, requested: d.requested || `${t.name} test.`,
        rows,
        comments: d.comment || `${fails ? '' : 'All results within specification. '}${minor ? `Largest single impurity: ${minor.area_pct.toFixed(2)} % (${minor.name.toLowerCase()}).` : ''}`.trim(),
        analyst: 'Laboratory analyst', analyst_role: `${brand} laboratory`,
        hplc: certs.normaliseHplc({ peaks, hplc_wavelength: d.wavelength, seed: seedFrom('demo:' + d.slug + ':trace') }),
      },
    });
    made++;
  });
  return made;
}

// ---- the example order ----------------------------------------------------------------------
// One guest order that went through every step, from payment to a signed report, so the whole flow can be
// clicked through. It is created through the same functions as a real order (cart lines, createOrder, the
// status moves, issueCertificate) with its dates spread over the two weeks before it is made. It is marked
// is_demo on the order and on the report, its emails are stored in the outbox and never sent, and
// "Purge sample reports" removes it with everything that belongs to it.
const EXAMPLE = {
  orderNo: 'ORD-EXAMP',
  email: 'example@example.com',                    // reserved domain (RFC 2606): nothing can ever arrive there
  slugs: ['semaglutide', 'tirzepatide', 'retatrutide', 'bpc-157'],
  addons: ['heavy-metals', 'endotoxin'],
  declared: '10 mg', lot: 'SG2410-07', purity: 99.31, content: 10.18, endotoxin: '0.06 EU/mg',
  address: 'EXAMPLE-ORDER-NO-REAL-WALLET', carrier: 'Tracked mail', tracking: 'EXAMPLE-0001',
  note: 'Example order: sample data that shows every step. Not a real customer order. "Remove" under Sample reports on the dashboard deletes it with the sample reports.',
  actor: 'example data',
};
const exampleExists = () => !!get('SELECT 1 AS x FROM orders WHERE is_demo = 1 LIMIT 1');

// The exact USDT amount, as the checkout asks for it (payments.quoteCrypto): the total lowered by 1 to 99
// cents, a figure no open order uses. Drawn from a fixed seed, so a fresh install always shows the same one.
function exampleQuote(totalCents) {
  const start = 1 + Math.floor(mulberry32(seedFrom('example-order:amount'))() * 99);
  for (let i = 0; i < 99; i++) {
    const k = ((start + i - 1) % 99) + 1;
    const amount = ((totalCents - k) / 100).toFixed(2);
    if (totalCents - k > 0 && !get("SELECT 1 AS x FROM orders WHERE status = 'awaiting_payment' AND pay_method = 'crypto' AND pay_asset = 'USDT' AND pay_amount = ?", amount)) return { amount, adjustCents: -k };
  }
  return { amount: ((totalCents - 1) / 100).toFixed(2), adjustCents: -1 };
}

// Returns { orderNo, publicId }, or null when an example order exists already or no suitable test is in the catalog.
function seedExampleOrder({ now: nowMs = Date.now() } = {}) {
  if (exampleExists()) return null;
  const test = EXAMPLE.slugs.map((slug) => get('SELECT * FROM tests WHERE slug = ? AND active = 1 AND mol_weight IS NOT NULL', slug)).find(Boolean);
  if (!test) return null;
  // the cart line exactly as the test page puts it in the session, priced from the catalog as it stands
  const lines = store.cartLines([{ t: test.id, a: EXAMPLE.addons, amt: EXAMPLE.declared, lot: EXAMPLE.lot, mfr: '' }]);
  if (!lines.length) return null;
  const subtotal = store.subtotal(lines);
  const quote = exampleQuote(subtotal);
  // a realistic two weeks: placed 17 days ago, report issued 4 days ago
  const at = (daysAgo, h, m) => { const d = new Date(nowMs - daysAgo * day); d.setUTCHours(h, m, 0, 0); return d.toISOString(); };
  const T = { placed: at(17, 9, 42), paid: at(17, 11, 8), shipped: at(16, 14, 25), received: at(10, 10, 5), analysis: at(9, 8, 40), complete: at(5, 16, 20), issued: at(4, 11, 15) };

  // Each step runs in its own transaction, as it does for a real order; a failure half-way removes the rest again.
  try {
    const order = orders.createOrder({
      email: EXAMPLE.email, notes: '', lines, subtotal, orderNo: EXAMPLE.orderNo, isDemo: true, at: T.placed,
      pay: { method: 'crypto', asset: 'USDT', amount: quote.amount, adjustCents: quote.adjustCents, rate: '1.00', address: EXAMPLE.address, network: setting('usdt_network') || 'TRC-20 (Tron)' },
    });
    run('UPDATE orders SET admin_note = ? WHERE id = ?', EXAMPLE.note, order.id);
    mail.storeOrderEmail(order.id, 'placed', T.placed);
    const step = (status, when, extra = {}) => { orders.applyStatus(order.id, status, { actor: EXAMPLE.actor, at: when, ...extra }); mail.storeOrderEmail(order.id, status, when); };
    step('paid', T.paid, { reference: 'Example payment, no real transaction' });
    step('in_transit', T.shipped, { carrier: EXAMPLE.carrier, tracking: EXAMPLE.tracking, note: 'Marked as shipped by the customer' });
    step('received', T.received);
    step('in_analysis', T.analysis);
    step('analysis_complete', T.complete);

    // The report: the editor's starting values for this sample, filled in as the laboratory would.
    const sample = orders.samplesOf(order.id)[0];
    const base = certs.reportDefaults(sample.id);
    const values = {
      Identity: `${test.name}, ${(test.mol_weight + 0.02).toFixed(1)} Da`, Purity: `${EXAMPLE.purity.toFixed(2)} %`, Content: `${EXAMPLE.content.toFixed(2)} mg`,
      'Arsenic (As)': 'Not detected', 'Cadmium (Cd)': 'Not detected', 'Lead (Pb)': 'Not detected', 'Mercury (Hg)': 'Not detected', Endotoxin: EXAMPLE.endotoxin,
    };
    const rows = base.rows.map((r) => ({ ...r, result: values[r.test] || r.result || 'Not detected', outcome: 'PASS' }));
    const peaks = certs.samplePeaks(test.name, EXAMPLE.purity, `example-order:${test.slug}`);
    const minor = peaks.filter((p) => p.area_pct < 5).sort((a, b) => b.area_pct - a.area_pct)[0];
    const brand = setting('brand_name') || config.BRAND_NAME;
    const report = {
      ...base, d_issued: T.issued.slice(0, 10),
      sample: `${base.sample}, lyophilised powder`, description: VIAL, rows,
      comments: `All results within specification.${minor ? ` Largest single impurity: ${minor.area_pct.toFixed(2)} % (${minor.name.charAt(0).toLowerCase()}${minor.name.slice(1)}).` : ''}`,
      analyst: setting('report_released_by') || 'Laboratory analyst', analyst_role: `${brand} laboratory`,
      hplc: certs.normaliseHplc({ peaks, seed: seedFrom(`example-order:${test.slug}:trace`) }),
    };
    const publicId = certs.issueCertificate({ sampleId: sample.id, report, isDemo: true, isPublic: false, issuedAt: T.issued, dates: { analysed_on: report.d_analysed } });
    // the order completes as it does when the last report of an order is published
    step('certificate_issued', T.issued, { note: 'All reports published' });
    return { orderNo: order.order_no, publicId };
  } catch (e) {
    removeExampleOrders();
    throw e;
  }
}

// Removes every example order with its samples, status history, emails, report drafts and reports.
// Payment details live on the order row itself, so they go with it. Returns the number of orders removed.
function removeExampleOrders() {
  return tx(() => {
    const ids = all('SELECT id FROM orders WHERE is_demo = 1').map((o) => o.id);
    if (!ids.length) return 0;
    const inList = ids.map(() => '?').join(',');
    const samples = all(`SELECT id FROM order_samples WHERE order_id IN (${inList})`, ...ids).map((s) => s.id);
    for (const id of samples) certs.drafts.remove(`sample-${id}`);
    run(`DELETE FROM cert_revisions WHERE certificate_id IN (SELECT c.id FROM certificates c JOIN order_samples s ON s.id = c.sample_id WHERE c.is_demo = 1 AND s.order_id IN (${inList}))`, ...ids);
    run(`DELETE FROM certificates WHERE is_demo = 1 AND sample_id IN (SELECT id FROM order_samples WHERE order_id IN (${inList}))`, ...ids);
    run(`DELETE FROM emails WHERE order_id IN (${inList})`, ...ids);
    run(`DELETE FROM orders WHERE id IN (${inList})`, ...ids);            // samples and events go with it (ON DELETE CASCADE)
    return ids.length;
  });
}

function ensureAdmin(email, password) {
  if (!email || !password || get('SELECT 1 AS x FROM admin WHERE id = 1')) return false;
  run('INSERT INTO admin (id, email, pass_hash, created_at) VALUES (1, ?, ?, ?)', email.trim().toLowerCase(), hashPassword(password), now());
  return true;
}

// Obvious placeholders so the crypto checkout can be walked through before real wallets are entered.
function placeholderWallets() {
  setSetting('btc_address', 'REPLACE-IN-ADMIN-BTC-ADDRESS');
  setSetting('usdt_address', 'REPLACE-IN-ADMIN-USDT-ADDRESS');
  setSetting('usdc_address', 'REPLACE-IN-ADMIN-USDC-ADDRESS');
  setSetting('wallets_are_placeholders', '1');
  if (!get("SELECT value FROM settings WHERE key = 'btc_usd_rate' AND value != ''")) setSetting('btc_usd_rate', '100000');
}

// samples: the sample reports and the example order (SEED_SAMPLE_CERTIFICATES switches both).
function seedAll({ samples = true, wallets = false } = {}) {
  seedCatalog();
  const made = samples ? seedSampleCertificates() : 0;
  let example = null;
  // the example order is a convenience: if it cannot be made, the site still starts (npm run demo can retry)
  if (samples) { try { example = seedExampleOrder(); } catch (e) { console.error('[seed] the example order was not created:', e.message); } }
  if (wallets) placeholderWallets();
  return { tests: get('SELECT COUNT(*) AS n FROM tests').n, addons: get('SELECT COUNT(*) AS n FROM addons').n, sampleCertificates: made, exampleOrder: example ? example.orderNo : '' };
}

// Removes every sample certificate and the example order in one step, before real results are published.
// Returns { reports, orders }: the number of sample reports and of example orders removed.
function purgeSampleData() {
  const reports = get('SELECT COUNT(*) AS n FROM certificates WHERE is_demo = 1').n;
  const removedOrders = removeExampleOrders();
  purgeSampleReports();
  return { reports, orders: removedOrders };
}
function purgeSampleReports() {
  return tx(() => {
    const n = get('SELECT COUNT(*) AS n FROM certificates WHERE is_demo = 1').n;
    run('DELETE FROM cert_revisions WHERE certificate_id IN (SELECT id FROM certificates WHERE is_demo = 1)');
    run('DELETE FROM certificates WHERE is_demo = 1');
    // An order whose only certificate was a sample record is no longer complete: step it back one stage.
    const orphaned = all(`SELECT o.id FROM orders o WHERE o.status = 'certificate_issued' AND EXISTS (
      SELECT 1 FROM order_samples s WHERE s.order_id = o.id AND NOT EXISTS (SELECT 1 FROM certificates c WHERE c.sample_id = s.id AND c.status = 'active'))`);
    for (const o of orphaned) {
      run("UPDATE orders SET status = 'analysis_complete', updated_at = ? WHERE id = ?", now(), o.id);
      run("DELETE FROM order_events WHERE order_id = ? AND status = 'certificate_issued'", o.id);
      run('INSERT INTO order_events (order_id, status, at, note) VALUES (?,?,?,?)', o.id, 'analysis_complete', now(), 'Sample report removed; a report is still to be published');
    }
    return n;
  });
}

module.exports = { seedAll, seedCatalog, seedSampleCertificates, seedExampleOrder, exampleExists, removeExampleOrders, ensureAdmin, placeholderWallets, purgeSampleData, EXAMPLE_ORDER_NO: EXAMPLE.orderNo };
