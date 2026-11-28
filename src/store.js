'use strict';
// Read models shared by the public routes.
const { get, all, setting } = require('./db');

// ---- how a test is shown in a list: a neutral photo and what the report contains -----------
const IMG = '/static/img/site/';
const PHOTOS = { vial: 'n-vial.jpg', vials: 'n-vials.jpg', oil: 'n-oil.jpg', capsules: 'n-capsules.jpg', tablets: 'n-tablets.jpg', blind: 'n-blind.jpg' };
function photoKey(t) {
  if (!t) return 'vial';
  if (t.kind === 'blind') return 'blind';
  if (t.category_slug === 'anabolic-steroids') return 'oil';
  if (t.category_slug === 'sarms') return 'capsules';
  if (t.category_slug === 'pharmaceutical') return /immunoassay|size-exclusion/i.test(t.method || '') ? 'vial' : 'tablets';
  if (t.kind === 'blend') return 'vials';
  return 'vial';
}
function measures(t) {
  if (t.kind === 'blind') return /id only/i.test(t.name) ? 'Identifies it' : 'Identifies it · Quantity';
  if (t.kind === 'blend') return 'Each component · Content';
  if (t.category_slug === 'anabolic-steroids') return 'Identity · Concentration';
  return 'Identity · Purity · Content';
}
function decorate(t) {
  if (!t) return t;
  const key = photoKey(t);
  return { ...t, photo: key, thumb: IMG + PHOTOS[key], gets: measures(t) };
}

const TEST_SELECT = `SELECT t.*, c.slug AS category_slug, c.name AS category_name FROM tests t LEFT JOIN categories c ON c.id = t.category_id`;
// Default order: tests that were ordered (and paid for) most come first, the catalog order breaks ties.
const ORDERED = `(SELECT COUNT(*) FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE s.test_id = t.id AND o.status NOT IN ('awaiting_payment', 'cancelled', 'refunded'))`;

function listTests({ category, q, kind } = {}) {
  let sql = `${TEST_SELECT} WHERE t.active = 1`;
  const params = [];
  if (category) { sql += ' AND c.slug = ?'; params.push(category); }
  if (kind) { sql += ' AND t.kind = ?'; params.push(kind); }
  if (q) { sql += ' AND (t.name LIKE ? OR t.cas LIKE ? OR t.aka LIKE ? OR t.summary LIKE ?)'; const like = `%${q}%`; params.push(like, like, like, like); }
  return all(`${sql} ORDER BY ${ORDERED} DESC, t.sort, t.id`, ...params).map(decorate);
}
const getTest = (slug) => decorate(get(`${TEST_SELECT} WHERE t.slug = ? AND t.active = 1`, slug));
const listAddons = () => all('SELECT * FROM addons WHERE active = 1 ORDER BY sort, id');
const listCategories = () => all(`SELECT c.*, (SELECT COUNT(*) FROM tests t WHERE t.category_id = c.id AND t.active = 1) AS n FROM categories c ORDER BY c.sort`);
// Photo for a test that may no longer be in the catalog (order history, published results).
function thumbOf({ id, slug, name } = {}) {
  const t = (id && get(`${TEST_SELECT} WHERE t.id = ?`, Number(id))) || (slug && get(`${TEST_SELECT} WHERE t.slug = ?`, slug)) || (name && get(`${TEST_SELECT} WHERE t.name = ?`, name)) || null;
  return IMG + PHOTOS[photoKey(t)];
}

// The cart lives in the session as [{ t: testId, a: [addonSlug], amt, lot, mfr }].
function cartLines(cart) {
  const addons = listAddons();
  const lines = [];
  (Array.isArray(cart) ? cart : []).forEach((item, index) => {
    const test = decorate(get(`${TEST_SELECT} WHERE t.id = ? AND t.active = 1`, Number(item.t)));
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

const pctOfLabel = (content, label) => (content !== null && content !== undefined && label ? Math.round(content / label * 1000) / 10 : null);

// Certificates for listings (ledger, public results, ticker), newest first.
function certificateRows({ publicOnly = false, limit = 500 } = {}) {
  const thumbs = new Map();
  const thumb = (name) => { if (!thumbs.has(name)) thumbs.set(name, thumbOf({ name })); return thumbs.get(name); };
  return all(`SELECT c.public_id, c.status, c.is_demo, c.is_public, c.created_at,
      (SELECT MAX(rev) FROM cert_revisions WHERE certificate_id = c.id) AS revs,
      (SELECT payload FROM cert_revisions WHERE certificate_id = c.id ORDER BY rev DESC LIMIT 1) AS payload
    FROM certificates c ${publicOnly ? "WHERE c.is_public = 1" : ''} ORDER BY c.created_at DESC LIMIT ?`, limit)
    .map((r) => {
      let d = null; try { d = JSON.parse(r.payload); } catch { /* listed without values */ }
      return {
        public_id: r.public_id, status: r.status, is_demo: r.is_demo, is_public: r.is_public, created_at: r.created_at, issued_at: r.created_at, revs: r.revs,
        substance: d ? d.sample.substance : '', declared: d ? d.sample.declared_amount : '', lot: d ? d.sample.lot : '', manufacturer: d ? d.sample.manufacturer : '',
        analysed_on: d ? d.sample.analysed_on : '', purity: d ? d.results.hplc_purity_pct : null, content_mg: d ? d.results.content_mg : null, verdict: d ? d.verdict : '',
        content_pct: d ? pctOfLabel(d.results.content_mg, d.results.label_mg) : null,
        thumb: thumb(d ? (d.sample.test || d.sample.substance) : ''),
      };
    });
}

// The headline values of one certificate (latest revision), for the home page and the order page.
function certificateSummary(publicId) {
  const row = get(`SELECT c.public_id, c.status, c.is_demo, c.is_public, r.payload, r.issued_at, r.rev FROM certificates c
    JOIN cert_revisions r ON r.certificate_id = c.id WHERE c.public_id = ? ORDER BY r.rev DESC LIMIT 1`, publicId);
  if (!row) return null;
  let d; try { d = JSON.parse(row.payload); } catch { return null; }
  const R = d.results || {}, spec = d.specification || {}, ms = R.ms || {}, endo = R.endotoxin || {};
  const peaks = (d.hplc && d.hplc.peaks) || [];
  const main = peaks.reduce((m, p) => (p.area_pct > (m ? m.area_pct : 0) ? p : m), null);
  const contentPct = pctOfLabel(R.content_mg, R.label_mg);
  return {
    public_id: row.public_id, status: row.status, is_demo: row.is_demo, is_public: row.is_public, rev: row.rev, issued_at: row.issued_at,
    substance: d.sample.substance, declared: d.sample.declared_amount, sample_code: d.sample.sample_code, thumb: thumbOf({ name: d.sample.test || d.sample.substance }),
    verdict: d.verdict,
    purity: R.hplc_purity_pct ?? null, purity_ok: R.hplc_purity_pct !== null && R.hplc_purity_pct !== undefined && spec.purity_min_pct ? R.hplc_purity_pct >= spec.purity_min_pct : null,
    content_mg: R.content_mg ?? null, label_mg: R.label_mg ?? null, content_pct: contentPct,
    content_ok: contentPct !== null && spec.content_tolerance_pct ? Math.abs(contentPct - 100) <= spec.content_tolerance_pct : null,
    ms_expected: ms.expected_da ?? null, ms_observed: ms.observed_da ?? null, ms_result: ms.result || '',
    main_rt: main ? main.rt : null, wavelength: d.hplc ? d.hplc.wavelength_nm : null,
    endotoxin: endo.value_eu_mg !== null && endo.value_eu_mg !== undefined ? { value: endo.value_eu_mg, below_loq: !!endo.below_loq, result: endo.result } : null,
    detected: (R.contaminants || []).filter((c) => c.concern && c.result === 'Detected').map((c) => c.name),
    screened: (R.contaminants || []).some((c) => c.concern),
    hplc: d.hplc,
  };
}

module.exports = { listTests, getTest, listAddons, listCategories, thumbOf, cartLines, subtotal, liveStats, certificateRows, certificateSummary };
