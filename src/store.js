'use strict';
// Read models shared by the public routes.
const { get, all, setting } = require('./db');

function listTests({ category, q, kind } = {}) {
  let sql = `SELECT t.*, c.slug AS category_slug, c.name AS category_name FROM tests t LEFT JOIN categories c ON c.id = t.category_id WHERE t.active = 1`;
  const params = [];
  if (category) { sql += ' AND c.slug = ?'; params.push(category); }
  if (kind) { sql += ' AND t.kind = ?'; params.push(kind); }
  if (q) { sql += ' AND (t.name LIKE ? OR t.cas LIKE ? OR t.aka LIKE ? OR t.summary LIKE ?)'; const like = `%${q}%`; params.push(like, like, like, like); }
  return all(sql + ' ORDER BY t.sort, t.id', ...params);
}
const getTest = (slug) => get(`SELECT t.*, c.slug AS category_slug, c.name AS category_name FROM tests t LEFT JOIN categories c ON c.id = t.category_id WHERE t.slug = ? AND t.active = 1`, slug);
const listAddons = () => all('SELECT * FROM addons WHERE active = 1 ORDER BY sort, id');

// The cart lives in the session as [{ t: testId, a: [addonSlug], amt, lot, mfr }].
function cartLines(cart) {
  const addons = listAddons();
  const lines = [];
  (Array.isArray(cart) ? cart : []).forEach((item, index) => {
    const test = get('SELECT * FROM tests WHERE id = ? AND active = 1', Number(item.t));
    if (!test) return;
    const chosen = addons.filter((a) => (item.a || []).includes(a.slug)).map((a) => ({ slug: a.slug, name: a.name, price_cents: a.price_cents }));
    lines.push({ index, test, addons: chosen, declared_amount: item.amt || '', lot: item.lot || '', manufacturer: item.mfr || '', line_cents: test.price_cents + chosen.reduce((n, a) => n + a.price_cents, 0) });
  });
  return lines;
}
const subtotal = (lines) => lines.reduce((s, l) => s + l.line_cents, 0);

// Headline figures, computed live from real orders and certificates. Sample records are counted separately.
function liveStats() {
  const real = get("SELECT COUNT(*) AS n FROM certificates WHERE is_demo = 0").n;
  const turn = get(`SELECT AVG(julianday(i.at) - julianday(r.at)) AS d FROM orders o
    JOIN order_events r ON r.order_id = o.id AND r.status = 'received'
    JOIN order_events i ON i.order_id = o.id AND i.status = 'certificate_issued'`).d;
  return {
    analysed: real,
    samples: get("SELECT COUNT(*) AS n FROM certificates WHERE is_demo = 1").n,
    turnaround: turn ? Math.round(turn * 10) / 10 : null,
    target: parseInt(setting('turnaround_target_days'), 10) || 5,
    tests: get('SELECT COUNT(*) AS n FROM tests WHERE active = 1').n,
    addons: get('SELECT COUNT(*) AS n FROM addons WHERE active = 1').n,
    lookups: get('SELECT COUNT(*) AS n FROM verify_log WHERE found = 1').n,
    in_lab: get("SELECT COUNT(*) AS n FROM orders WHERE status IN ('received','in_analysis','analysis_complete')").n,
  };
}

// Certificates for listings (ledger, public results, ticker), newest first.
function certificateRows({ publicOnly = false, limit = 500 } = {}) {
  return all(`SELECT c.public_id, c.status, c.is_demo, c.is_public, c.created_at,
      (SELECT MAX(rev) FROM cert_revisions WHERE certificate_id = c.id) AS revs,
      (SELECT payload FROM cert_revisions WHERE certificate_id = c.id ORDER BY rev DESC LIMIT 1) AS payload
    FROM certificates c ${publicOnly ? "WHERE c.is_public = 1" : ''} ORDER BY c.created_at DESC LIMIT ?`, limit)
    .map((r) => {
      let d = null; try { d = JSON.parse(r.payload); } catch { /* listed without values */ }
      return {
        public_id: r.public_id, status: r.status, is_demo: r.is_demo, is_public: r.is_public, created_at: r.created_at, revs: r.revs,
        substance: d ? d.sample.substance : '', declared: d ? d.sample.declared_amount : '', lot: d ? d.sample.lot : '', manufacturer: d ? d.sample.manufacturer : '',
        analysed_on: d ? d.sample.analysed_on : '', purity: d ? d.results.hplc_purity_pct : null, content_mg: d ? d.results.content_mg : null, verdict: d ? d.verdict : '',
      };
    });
}

module.exports = { listTests, getTest, listAddons, cartLines, subtotal, liveStats, certificateRows };
