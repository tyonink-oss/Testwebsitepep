'use strict';
// Read models shared by storefront routes.
const { get, all, setting } = require('./db');
const certs = require('./certs');

function productCard(p) {
  const variants = all('SELECT * FROM variants WHERE product_id = ? AND active = 1 ORDER BY sort, id', p.id);
  const prices = variants.map((v) => v.price_cents);
  const cert = p.kind === 'peptide' ? certs.currentForProduct(p.id) : null;
  return {
    ...p,
    variants,
    from_cents: prices.length ? Math.min(...prices) : 0,
    in_stock: variants.some((v) => v.stock > 0),
    sizes: variants.map((v) => v.label),
    cert: cert && cert.chainValid ? {
      id: cert.cert.public_id, purity: cert.current.data.results.hplc_purity_pct, batch: cert.current.data.batch.number,
      sample: !!cert.cert.is_demo, verdict: cert.current.data.verdict, tested_on: cert.current.data.batch.tested_on,
    } : null,
  };
}
function listProducts({ category, q, sort } = {}) {
  let sql = `SELECT p.*, c.slug AS category_slug, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.active = 1`;
  const params = [];
  if (category) { sql += ' AND c.slug = ?'; params.push(category); }
  if (q) { sql += ' AND (p.name LIKE ? OR p.cas LIKE ? OR p.sequence LIKE ? OR p.summary LIKE ?)'; const like = `%${q}%`; params.push(like, like, like, like); }
  sql += ' ORDER BY p.sort, p.id';
  let items = all(sql, ...params).map(productCard);
  if (sort === 'price-asc') items.sort((a, b) => a.from_cents - b.from_cents);
  else if (sort === 'price-desc') items.sort((a, b) => b.from_cents - a.from_cents);
  else if (sort === 'name') items.sort((a, b) => a.name.localeCompare(b.name));
  else if (sort === 'purity') items.sort((a, b) => (b.cert ? b.cert.purity : 0) - (a.cert ? a.cert.purity : 0));
  return items;
}
function getProduct(slug) {
  const p = get(`SELECT p.*, c.slug AS category_slug, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.slug = ? AND p.active = 1`, slug);
  return p ? productCard(p) : null;
}

// Cart lines from the session map { variantId: qty }, dropping anything no longer purchasable.
function cartLines(cart) {
  const lines = [];
  for (const [vid, qtyRaw] of Object.entries(cart || {})) {
    const v = get(`SELECT v.*, p.name AS product_name, p.slug AS product_slug, p.image AS product_image, p.id AS pid FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ? AND v.active = 1 AND p.active = 1`, Number(vid));
    if (!v) continue;
    const qty = Math.max(0, Math.min(Number(qtyRaw) || 0, v.stock, 50));
    if (qty < 1) continue;
    lines.push({ variant: v, qty, line_cents: v.price_cents * qty });
  }
  return lines;
}
function totals(lines) {
  const subtotal = lines.reduce((s, l) => s + l.line_cents, 0);
  const flat = parseInt(setting('shipping_flat_cents'), 10) || 0;
  const freeOver = parseInt(setting('shipping_free_over_cents'), 10) || 0;
  const shipping = !lines.length ? 0 : (freeOver && subtotal >= freeOver ? 0 : flat);
  return { subtotal, shipping, total: subtotal + shipping, free_over: freeOver, to_free: freeOver ? Math.max(0, freeOver - subtotal) : 0, free_pct: freeOver ? Math.min(100, Math.round(subtotal / freeOver * 100)) : 0 };
}

// Headline figures for the home page, computed live from the published records.
function liveStats() {
  const row = get(`SELECT COUNT(*) AS n FROM certificates WHERE status = 'active'`);
  const revs = all(`SELECT r.payload FROM cert_revisions r JOIN certificates c ON c.id = r.certificate_id
    WHERE c.status = 'active' AND r.rev = (SELECT MAX(rev) FROM cert_revisions WHERE certificate_id = c.id)`);
  const purities = revs.map((r) => { try { return JSON.parse(r.payload).results.hplc_purity_pct; } catch { return null; } }).filter((v) => typeof v === 'number');
  return {
    certificates: row.n,
    mean_purity: purities.length ? purities.reduce((a, b) => a + b, 0) / purities.length : null,
    products: get('SELECT COUNT(*) AS n FROM products WHERE active = 1').n,
    lookups: get('SELECT COUNT(*) AS n FROM verify_log WHERE found = 1').n,
  };
}

module.exports = { productCard, listProducts, getProduct, cartLines, totals, liveStats };
