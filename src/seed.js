'use strict';
// Seeds the catalog and one or two SAMPLE batches per peptide so every flow works from the first boot.
const { get, all, run, tx, now, setSetting } = require('./db');
const { slugify, mulberry32, seedFrom, hashPassword } = require('./util');
const catalog = require('./catalog');
const certs = require('./certs');

const day = 86400000;
const isoDay = (d) => d.toISOString().slice(0, 10);

// Short unique product code used as the SKU stem, e.g. BPC157, GHRP2, GHRP6.
function skuCode(slug) {
  const base = slug.replace(/[^a-z0-9]/g, '').toUpperCase();
  const taken = (code) => !!get('SELECT 1 AS x FROM variants WHERE sku LIKE ?', code + '-%');
  for (let len = Math.min(6, base.length); len <= base.length; len++) if (!taken(base.slice(0, len))) return base.slice(0, len);
  for (let n = 2; ; n++) if (!taken(base + n)) return base + n;
}

function seedCatalog() {
  tx(() => {
    catalog.categories.forEach((c, i) => {
      run('INSERT OR IGNORE INTO categories (slug, name, blurb, sort) VALUES (?,?,?,?)', c.slug, c.name, c.blurb, i);
    });
    catalog.products.forEach((p, i) => {
      const slug = p.slug || slugify(p.name);
      if (get('SELECT 1 AS x FROM products WHERE slug = ?', slug)) return;
      const cat = get('SELECT id FROM categories WHERE slug = ?', p.category);
      const info = run(`INSERT INTO products (slug, name, category_id, kind, art, cas, formula, mol_weight, sequence, summary, description, storage, image, active, sort, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        slug, p.name, cat.id, p.kind, p.art + (p.tint ? ':' + p.tint : ''), p.cas || '', p.formula || '', p.mw ?? null, p.sequence || '', p.summary, p.description, p.storage || '', slug, 1, i, now());
      const pid = Number(info.lastInsertRowid);
      const code = skuCode(slug);
      p.sizes.forEach(([label, mg, price, stock], j) => {
        const sku = `${code}-${label.replace(/[^0-9a-zA-Z]/g, '').toUpperCase()}`;
        run('INSERT INTO variants (product_id, sku, label, amount_mg, price_cents, stock, sort, active) VALUES (?,?,?,?,?,?,?,1)', pid, sku, label, mg, price, stock, j);
      });
    });
  });
}

function seedSampleBatches() {
  const products = all("SELECT * FROM products WHERE kind = 'peptide' ORDER BY sort");
  let made = 0;
  for (const p of products) {
    if (get('SELECT 1 AS x FROM batches WHERE product_id = ?', p.id)) continue;
    const variants = all('SELECT * FROM variants WHERE product_id = ? ORDER BY sort', p.id);
    const rnd = mulberry32(seedFrom('batches:' + p.slug));
    const code = p.slug.replace(/[^a-z0-9]/g, '').slice(0, 3).toUpperCase();
    const count = rnd() < 0.55 ? 2 : 1;
    for (let i = count - 1; i >= 0; i--) {
      // i = 0 is the current batch; older batches are dated earlier.
      const tested = new Date(Date.now() - (6 + Math.floor(rnd() * 30) + i * 75) * day);
      const made_ = new Date(tested.getTime() - (9 + Math.floor(rnd() * 12)) * day);
      const variant = variants[Math.min(variants.length - 1, i === 0 ? Math.floor(rnd() * variants.length) : 0)];
      const batchNo = `${code}${String(made_.getUTCFullYear()).slice(2)}${String(made_.getUTCMonth() + 1).padStart(2, '0')}-${String(100 + Math.floor(rnd() * 900))}`;
      if (get('SELECT 1 AS x FROM batches WHERE batch_no = ?', batchNo)) continue;
      const info = run('INSERT INTO batches (product_id, variant_id, batch_no, manufactured_on, tested_on, is_current, is_demo, created_at) VALUES (?,?,?,?,?,?,1,?)',
        p.id, variant.id, batchNo, isoDay(made_), isoDay(tested), i === 0 ? 1 : 0, now());
      certs.issueCertificate({
        batchId: Number(info.lastInsertRowid),
        input: certs.sampleInput(p, variant, batchNo),
        lab: { name: '', report_no: '', accreditation: '' },
        isDemo: true,
        issuedAt: new Date(tested.getTime() + (1 + Math.floor(rnd() * 3)) * day + Math.floor(rnd() * 8 * 3600000)).toISOString(),
      });
      made++;
    }
  }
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

function seedAll({ sampleBatches = true, wallets = false } = {}) {
  seedCatalog();
  const made = sampleBatches ? seedSampleBatches() : 0;
  if (wallets) placeholderWallets();
  return { products: get('SELECT COUNT(*) AS n FROM products').n, sampleCertificates: made };
}

// Removes every sample batch and certificate in one step, before real results are published.
function purgeSampleData() {
  return tx(() => {
    const n = get('SELECT COUNT(*) AS n FROM certificates WHERE is_demo = 1').n;
    run('DELETE FROM cert_revisions WHERE certificate_id IN (SELECT id FROM certificates WHERE is_demo = 1)');
    run('DELETE FROM certificates WHERE is_demo = 1');
    run('DELETE FROM batches WHERE is_demo = 1');
    return n;
  });
}

module.exports = { seedAll, seedCatalog, seedSampleBatches, ensureAdmin, placeholderWallets, purgeSampleData };
