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
const ORDERED = `(SELECT COUNT(*) FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE s.test_id = t.id AND o.is_demo = 0 AND o.status NOT IN ('awaiting_payment', 'cancelled', 'refunded'))`;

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
    lines.push({ index, id: item.id || '', test, addons: chosen, declared_amount: item.amt || '', lot: item.lot || '', manufacturer: item.mfr || '', line_cents: test.price_cents + chosen.reduce((n, a) => n + a.price_cents, 0) });
  });
  return lines;
}
const subtotal = (lines) => lines.reduce((s, l) => s + l.line_cents, 0);

// The turnaround is promised in working days, so it is measured in them: the working days (Monday to Friday) after
// the day the sample was received, up to and including the day the report was issued. A report on the next working
// day took 1, one on the same day (or over a weekend) took 0. Days are UTC dates; public holidays are not known to
// the site and count as working days.
const DAY_MS = 86400000;
function workingDays(fromIso, toIso) {
  const from = Math.floor(Date.parse(fromIso) / DAY_MS), to = Math.floor(Date.parse(toIso) / DAY_MS);
  let n = 0;
  for (let d = from + 1; d <= to; d++) if ((d + 4) % 7 !== 0 && (d + 4) % 7 !== 6) n++;   // day 0 (1 Jan 1970) was a Thursday
  return n;
}
// Average working days from "sample received" to "report issued" over the finished orders that match `where`
// (a condition on orders o), rounded to one decimal; null while there is none.
function turnaroundOf(where, ...params) {
  const done = all(`SELECT r.at AS r, i.at AS i FROM orders o
    JOIN (SELECT order_id, MAX(at) AS at FROM order_events WHERE status = 'received' GROUP BY order_id) r ON r.order_id = o.id
    JOIN (SELECT order_id, MIN(at) AS at FROM order_events WHERE status = 'certificate_issued' GROUP BY order_id) i ON i.order_id = o.id
    WHERE ${where}`, ...params);
  return done.length ? Math.round(done.reduce((n, x) => n + workingDays(x.r, x.i), 0) / done.length * 10) / 10 : null;
}

// Headline figures, computed live from real orders and certificates. Sample records are counted separately:
// the example order, sample reports and look-ups of sample reports never count towards a public figure.
function liveStats() {
  // samples, not reports: a corrected, revoked or reissued report is still the one sample
  const real = get('SELECT COUNT(DISTINCT COALESCE(sample_id, -id)) AS n FROM certificates WHERE is_demo = 0').n;
  const turn = turnaroundOf('o.is_demo = 0 AND NOT EXISTS (SELECT 1 FROM order_samples s JOIN certificates c ON c.sample_id = s.id WHERE s.order_id = o.id AND c.is_demo = 1)');
  return {
    analysed: real,
    reports: get('SELECT COUNT(*) AS n FROM certificates WHERE is_demo = 0').n,
    samples: get("SELECT COUNT(*) AS n FROM certificates WHERE is_demo = 1").n,
    turnaround: turn,                                       // working days, see turnaroundOf
    target: parseInt(setting('turnaround_target_days'), 10) || 5,
    tests: get('SELECT COUNT(*) AS n FROM tests WHERE active = 1').n,
    addons: get('SELECT COUNT(*) AS n FROM addons WHERE active = 1').n,
    lookups: get('SELECT COUNT(*) AS n FROM verify_log v JOIN certificates c ON c.public_id = v.public_id WHERE v.found = 1 AND c.is_demo = 0').n,
    in_lab: get("SELECT COUNT(*) AS n FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE o.is_demo = 0 AND o.status IN ('received','in_analysis','analysis_complete')").n,
  };
}

// ---- certificates as the public pages show them ----------------------------------------------
// A stored payload can be of an older or the current schema; certs.sheetModel reads either and gives the
// result rows (test, method, result, specification, outcome) that the report itself prints.
const pctOfLabel = (content, label) => (content !== null && content !== undefined && label ? Math.round(content / label * 1000) / 10 : null);
const ROW = {
  identity: /^\s*identity\b/i, purity: /^\s*((rp-)?hplc\s+|uv\s+)?purity\b/i,
  content: /^\s*(content|quantity|amount|assay|concentration|potency)\b/i, endotoxin: /^\s*endotoxin\b/i,
};
const VALUE = /^([<>≤≥]?\s*\d+(?:\.\d+)?)\s*(.*)$/;
// One result row, split for display: "99.70 %" -> value "99.70", unit "%".
function cell(row) {
  if (!row) return null;
  const m = VALUE.exec(row.result);
  const spec = row.specification && !/^report$/i.test(row.specification) ? row.specification : '';
  return { test: row.test, method: row.method, result: row.result, value: m ? m[1].replace(/\s+/g, ' ') : row.result, unit: m ? m[2] : '', spec, outcome: row.outcome };
}
function readPayload(payload) {
  let d; try { d = JSON.parse(payload); } catch { return null; }
  let m = null; try { m = require('./certs').sheetModel(d); } catch { /* shown without values */ }
  if (!m) return null;
  const numbers = d.results || {};
  const labelMg = require('./certs').labelMg(m.declared_amount);
  const find = (re) => m.rows.find((r) => re.test(r.test) && r.result) || null;
  return {
    d, m, find,
    purity: typeof numbers.hplc_purity_pct === 'number' ? numbers.hplc_purity_pct : null,
    content_mg: typeof numbers.content_mg === 'number' ? numbers.content_mg : null,
    label_mg: labelMg, content_pct: pctOfLabel(typeof numbers.content_mg === 'number' ? numbers.content_mg : null, labelMg),
  };
}

// Certificates for listings (ledger, public results, ticker), newest first.
function certificateRows({ publicOnly = false, limit = 500 } = {}) {
  const thumbs = new Map();
  const thumb = (name) => { if (!thumbs.has(name)) thumbs.set(name, thumbOf({ name })); return thumbs.get(name); };
  return all(`SELECT c.public_id, c.status, c.is_demo, c.is_public, c.created_at,
      (SELECT MAX(rev) FROM cert_revisions WHERE certificate_id = c.id) AS revs,
      (SELECT payload FROM cert_revisions WHERE certificate_id = c.id ORDER BY rev DESC LIMIT 1) AS payload
    FROM certificates c ${publicOnly ? "WHERE c.is_public = 1" : ''} ORDER BY c.created_at DESC LIMIT ?`, limit)
    .map((r) => {
      const p = readPayload(r.payload), d = p ? p.d : null, m = p ? p.m : null;
      return {
        public_id: r.public_id, status: r.status, is_demo: r.is_demo, is_public: r.is_public, created_at: r.created_at, issued_at: r.created_at, revs: r.revs,
        substance: d ? d.sample.substance : '', declared: d ? d.sample.declared_amount : '', lot: d ? d.sample.lot : '', manufacturer: d ? d.sample.manufacturer : '',
        analysed_on: d ? d.sample.analysed_on : '', purity: p ? p.purity : null, content_mg: p ? p.content_mg : null, verdict: d ? d.verdict : '',
        content_pct: p ? p.content_pct : null,
        // as printed on the report: PASS or FAIL over all result rows, and the headline values as text
        overall: m ? m.overall : '', purity_text: m ? m.t_purity : '', content_text: m ? m.t_content : '', identified: m ? m.t_identity : '',
        thumb: thumb(d ? (d.sample.test || d.sample.substance) : ''),
      };
    });
}

// The headline values of one certificate (latest revision), for the home page and the order page.
function certificateSummary(publicId) {
  const row = get(`SELECT c.public_id, c.status, c.is_demo, c.is_public, r.payload, r.issued_at, r.rev FROM certificates c
    JOIN cert_revisions r ON r.certificate_id = c.id WHERE c.public_id = ? ORDER BY r.rev DESC LIMIT 1`, publicId);
  const p = row ? readPayload(row.payload) : null;
  if (!p) return null;
  const { d, m } = p;
  const peaks = (m.hplc && m.hplc.peaks) || [];
  const main = peaks.reduce((best, k) => (k.area_pct > (best ? best.area_pct : 0) ? k : best), null);
  return {
    public_id: row.public_id, status: row.status, is_demo: row.is_demo, is_public: row.is_public, rev: row.rev, issued_at: row.issued_at,
    substance: d.sample.substance, declared: d.sample.declared_amount, sample_code: d.sample.sample_code, thumb: thumbOf({ name: d.sample.test || d.sample.substance }),
    overall: m.overall, fails: m.fails, verdict_text: m.verdict_text, purity_text: m.t_purity, content_text: m.t_content, identified: m.t_identity,
    purity: p.purity, content_mg: p.content_mg, label_mg: p.label_mg, content_pct: p.content_pct,
    identity: cell(p.find(ROW.identity)), purityRow: cell(p.find(ROW.purity)), contentRow: cell(p.find(ROW.content)), endotoxin: cell(p.find(ROW.endotoxin)),
    // the rows that carry a verdict, for a compact "what was checked" line
    checks: m.rows.filter((r) => r.outcome === 'PASS' || r.outcome === 'FAIL').map((r) => ({ test: r.test, ok: r.outcome === 'PASS' })),
    main_rt: main ? main.rt : null, wavelength: m.hplc ? m.hplc.wavelength_nm : null, hplc: m.hplc,
  };
}

module.exports = { listTests, getTest, listAddons, listCategories, thumbOf, cartLines, subtotal, liveStats, workingDays, turnaroundOf, certificateRows, certificateSummary };
