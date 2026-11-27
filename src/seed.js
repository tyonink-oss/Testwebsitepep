'use strict';
// Seeds the test catalog, the add-ons and a handful of SAMPLE certificates so every flow works from the first boot.
const { get, all, run, tx, now, setSetting, setting } = require('./db');
const { slugify, mulberry32, seedFrom, hashPassword } = require('./util');
const config = require('./config');
const catalog = require('./catalog');
const certs = require('./certs');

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

// Sample certificates: example data, flagged as such, listed on the public results page.
const DEMOS = [
  ['retatrutide', '10 mg', 'DEMO-2025'], ['bpc-157', '10 mg'], ['tirzepatide', '15 mg'], ['semaglutide', '5 mg'], ['tb-500', '10 mg'],
  ['ipamorelin', '5 mg'], ['ghk-cu', '50 mg'], ['epithalon', '10 mg'], ['melanotan-ii', '10 mg'], ['mots-c', '10 mg'], ['tesamorelin', '10 mg'], ['selank', '5 mg'],
];
function seedSampleCertificates() {
  if (get('SELECT 1 AS x FROM certificates WHERE is_demo = 1 LIMIT 1')) return 0;
  const prefix = setting('cert_prefix') || config.CERT_PREFIX;
  let made = 0;
  DEMOS.forEach(([slug, amount, fixed], i) => {
    const t = get('SELECT * FROM tests WHERE slug = ?', slug);
    if (!t) return;
    const rnd = mulberry32(seedFrom('demo:' + slug));
    const analysed = new Date(Date.now() - (3 + i * 4 + Math.floor(rnd() * 3)) * day);
    const received = new Date(analysed.getTime() - (2 + Math.floor(rnd() * 3)) * day);
    const sample = {
      substance: t.name, test: t.name, cas: t.cas, formula: t.formula, mol_weight: t.mol_weight,
      declared_amount: amount, lot: `LOT-${String(1000 + Math.floor(rnd() * 9000))}`, manufacturer: '',
      sample_code: `SAMPLE-${String(i + 1).padStart(2, '0')}`, order_ref: '', received_on: isoDay(received), analysed_on: isoDay(analysed),
    };
    certs.issueCertificate({
      sample, input: certs.sampleInput(sample, 'demo:' + slug), isDemo: true, isPublic: true,
      publicId: fixed ? `${prefix}-${fixed}` : undefined,
      issuedAt: new Date(analysed.getTime() + (0.4 + rnd()) * day).toISOString(),
    });
    made++;
  });
  return made;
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

function seedAll({ samples = true, wallets = false } = {}) {
  seedCatalog();
  const made = samples ? seedSampleCertificates() : 0;
  if (wallets) placeholderWallets();
  return { tests: get('SELECT COUNT(*) AS n FROM tests').n, addons: get('SELECT COUNT(*) AS n FROM addons').n, sampleCertificates: made };
}

// Removes every sample certificate in one step, before real results are published.
function purgeSampleData() {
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
      run('INSERT INTO order_events (order_id, status, at, note) VALUES (?,?,?,?)', o.id, 'analysis_complete', now(), 'Sample certificate removed; a certificate is still to be issued');
    }
    return n;
  });
}

module.exports = { seedAll, seedCatalog, seedSampleCertificates, ensureAdmin, placeholderWallets, purgeSampleData };
