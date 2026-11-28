'use strict';
const express = require('express');
const router = express.Router();
const config = require('../config');
const { get, all } = require('../db');
const store = require('../store');
const certs = require('../certs');
const mail = require('../mail');
const payments = require('../payments');
const qr = require('../qr');
const { buildTrace } = require('../chromatogram');
const { rateLimiter } = require('../util');
const { turnaroundOfLines } = require('./checkout');

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clean = (v, n) => String(v || '').trim().replace(/\s+/g, ' ').slice(0, n);

// A small chromatogram for the report teaser on the home page: signal as a share of the main peak.
function miniChart(hplc) {
  if (!hplc || !(hplc.peaks || []).length) return null;
  const trace = buildTrace(hplc);
  const X0 = 34, X1 = 612, Y0 = 176, Y1 = 20.4;
  const top = trace.yMax > 0 ? trace.yMax : 1;
  const x = (t) => X0 + (t / trace.run) * (X1 - X0);
  const y = (v) => Y0 - Math.max(0, Math.min(1, v / top)) * (Y0 - Y1);
  let d = '', lastX = -99, lastY = -99;
  trace.points.forEach(([t, v], i) => {
    const px = x(t), py = y(v);
    if (i && i < trace.points.length - 1 && Math.abs(py - lastY) < 0.35 && px - lastX < 14) return;   // flat baseline: skip
    d += `${i ? ' L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`;
    lastX = px; lastY = py;
  });
  const main = trace.peaks.find((p) => p.is_main) || null;
  const step = trace.run <= 12 ? 2 : trace.run <= 30 ? 5 : 10;
  const xt = [];
  for (let t = 0; t <= trace.run + 1e-9; t += step) xt.push({ x: x(t).toFixed(1), label: `${t} min`, anchor: t === 0 ? 'start' : t + step > trace.run + 1e-9 ? 'end' : 'middle' });
  return {
    tr: d, ar: `${d} L${X1.toFixed(1)},${Y0.toFixed(1)} L${X0.toFixed(1)},${Y0.toFixed(1)} Z`, x0: X0, x1: X1, y0: Y0,
    xt, yt: [0, 25, 50, 75, 100].map((p) => { const py = Y0 - (p / 100) * (Y0 - Y1); return { y: py.toFixed(1), ly: (py + 3).toFixed(1), label: p }; }),
    wavelength: hplc.wavelength_nm || 220,
    // the peak label goes left of the line from x 380 on, so that it fits at the larger label sizes too (site.css)
    main: main ? { x: x(main.rt).toFixed(1), lx: (x(main.rt) + (x(main.rt) > 380 ? -8 : 8)).toFixed(1), rt: main.rt, pct: main.area_pct, left: x(main.rt) > 380 } : null,
  };
}

// A report a visitor can open as an example: the same substance if one is public, otherwise a sample record.
function exampleReport(testName) {
  const rows = store.certificateRows({ publicOnly: true, limit: 60 }).filter((r) => r.status === 'active');
  return rows.find((r) => testName && r.substance === testName) || rows.find((r) => r.is_demo) || rows[0] || null;
}

// The dark read-out under the hero: only figures that exist in the database, never more than four.
function readout(stats) {
  const cells = [{ v: stats.tests, k: 'Tests in the catalog' }, { v: stats.addons, k: 'Add-on tests per sample' }];
  // in working days, as promised everywhere else; an average under one working day is not shown as "0.0"
  const wd = (n) => (n === 1 ? 'working day' : 'working days');
  if (stats.turnaround === null || stats.turnaround === undefined) cells.push({ v: stats.target, unit: wd(stats.target), k: 'Turnaround target' });
  else cells.push(stats.turnaround < 1 ? { v: '< 1', unit: wd(1), k: 'Average turnaround' } : { v: stats.turnaround, unit: wd(stats.turnaround), k: 'Average turnaround' });
  if (stats.analysed > 0) cells.push({ v: stats.analysed.toLocaleString('en-US'), k: stats.analysed === 1 ? 'Sample analysed' : 'Samples analysed' });
  if (stats.in_lab > 0) cells.push({ v: stats.in_lab.toLocaleString('en-US'), k: stats.in_lab === 1 ? 'Sample in the lab now' : 'Samples in the lab now' });
  if (stats.lookups > 0) cells.push({ v: stats.lookups.toLocaleString('en-US'), k: stats.lookups === 1 ? 'Report look-up served' : 'Report look-ups served' });
  return cells.filter((c) => c.v).slice(0, 4);
}

router.get('/', (req, res) => {
  const featuredSlugs = ['retatrutide', 'tirzepatide', 'semaglutide', 'bpc-157', 'bpc-157-plus-tb-500', 'human-growth-hormone', 'lgd-3033', 'tadalafil'];
  let featured = featuredSlugs.map((s) => store.getTest(s)).filter(Boolean);
  if (featured.length < 8) featured = featured.concat(store.listTests().filter((t) => !featured.some((f) => f.id === t.id))).slice(0, 8);
  const categories = store.listCategories();
  const latest = store.certificateRows({ publicOnly: true, limit: 6 });
  const first = latest.find((c) => c.status === 'active') || null;
  const hero = first ? store.certificateSummary(first.public_id) : null;
  const loaded = hero ? certs.loadCertificate(hero.public_id) : null;
  const stats = store.liveStats();
  res.render('home', {
    title: null, featured, categories, latest, hero, stats, readout: readout(stats), addons: store.listAddons(), spec: certs.SPEC,
    sigValid: !!(loaded && loaded.current && loaded.current.valid),
    chart: hero ? miniChart(hero.hplc) : null,
    heroQr: hero ? qr.svg(`${config.BASE_URL}/verify/${hero.public_id}`, { fg: '#0c0d0b', bg: '#ffffff', quiet: 1 }) : '',
    blind: categories.find((c) => c.slug === 'blind-screening') || null,
    coins: payments.methods().crypto,
  });
});

// ---- test catalog -------------------------------------------------------------------------
const TYPES = { substance: 'Single compound', blend: 'Blend', blind: 'Blind screening' };
function catalogPage(req, res) {
  const category = req.params.category || '';
  const cat = category ? get('SELECT * FROM categories WHERE slug = ?', category) : null;
  if (category && !cat) return res.status(404).render('error', { title: 'Category not found', code: 404, message: 'That category does not exist.' });
  const q = String(req.query.q || '').trim().slice(0, 60);
  const sort = ['name', 'price-asc', 'price-desc'].includes(req.query.sort) ? req.query.sort : '';
  const type = TYPES[req.query.type] ? String(req.query.type) : '';
  const matching = store.listTests({ category, q });
  const types = Object.entries(TYPES).map(([key, label]) => ({ key, label, n: matching.filter((t) => t.kind === key).length }));
  const items = type ? matching.filter((t) => t.kind === type) : matching;
  if (sort === 'price-asc') items.sort((a, b) => a.price_cents - b.price_cents);
  else if (sort === 'price-desc') items.sort((a, b) => b.price_cents - a.price_cents);
  else if (sort === 'name') items.sort((a, b) => a.name.localeCompare(b.name));
  // Links that keep the other choices: href({ sort: 'name' }), href({ type: '' }) ...
  const href = (over = {}) => {
    const state = { q, sort, type, ...over };
    const p = new URLSearchParams();
    for (const k of ['q', 'type', 'sort']) if (state[k]) p.set(k, state[k]);
    const s = p.toString();
    return req.path + (s ? '?' + s : '');
  };
  const stats = store.liveStats();
  res.render('tests', {
    title: cat ? cat.name : q ? `Search: ${q}` : 'Tests', cat, q, sort, type, types, typeLabel: TYPES[type] || '', items, total: items.length, href,
    categories: store.listCategories(), stats,
    metaDescription: cat ? cat.blurb : `${stats.tests} analyses for peptides, SARMs, steroids and pharma compounds. Search by name, alias or CAS number.`,
  });
}
router.get('/tests', catalogPage);
router.get('/tests/:category', catalogPage);

router.get('/test/:slug', (req, res) => {
  const t = store.getTest(req.params.slug);
  if (!t) return res.status(404).render('error', { title: 'Test not found', code: 404, message: 'This analysis is not in the catalog.' });
  const related = store.listTests({ category: t.category_slug }).filter((r) => r.id !== t.id).slice(0, 4);
  // ?edit=<line id> reopens a sample that is already in the order, with its details and add-ons filled in.
  const found = req.query.edit === undefined ? null : lineOf(cartOf(req), req.query.edit);
  const line = found && Number(found.t) === t.id ? found : null;
  const edit = line ? { id: line.id, declared_amount: line.amt || '', lot: line.lot || '', manufacturer: line.mfr || '', addons: line.a || [] } : null;
  const addons = store.listAddons();
  res.render('test', {
    title: t.kind === 'blind' || / (Test|Blend)$/.test(t.name) ? t.name : `${t.name} test`, t, addons, related, edit, metaDescription: t.summary,
    openMore: !!edit && addons.slice(5).some((a) => edit.addons.includes(a.slug)),   // a chosen add-on must not sit in the folded part
    formulaHtml: t.formula ? esc(t.formula).replace(/(\d+)/g, '<sub>$1</sub>') : '',
    example: exampleReport(t.name), coins: payments.methods().crypto, stats: store.liveStats(),
  });
});

// ---- cart: a list of samples, each with its test and add-ons --------------------------------
// Every line keeps a random id of its own in the session. Edit and Remove name a line by that id, never by its
// position, so a form from an out-of-date tab changes only the sample it was shown for, or nothing at all.
const LINE_ID = /^[A-Za-z0-9_-]{8,16}$/;
const newLineId = () => require('../util').token(6);
function cartOf(req) {
  const cart = Array.isArray(req.session.cart) ? req.session.cart : [];
  for (const item of cart) if (!LINE_ID.test(String(item.id || ''))) item.id = newLineId();   // a cart from before line ids
  return cart;
}
const lineOf = (cart, id) => (LINE_ID.test(String(id || '')) && cart.find((item) => item.id === String(id))) || null;
router.post('/cart/add', (req, res) => {
  const t = get('SELECT * FROM tests WHERE id = ? AND active = 1', parseInt(req.body.test_id, 10));
  if (!t) { req.flash('error', 'That analysis is not available.'); return res.redirect('/tests'); }
  const valid = store.listAddons().map((a) => a.slug);
  let chosen = req.body.addons || [];
  if (!Array.isArray(chosen)) chosen = [chosen];
  chosen = chosen.filter((s) => valid.includes(s));
  if (chosen.includes('rush') && chosen.includes('sterility')) chosen = chosen.filter((s) => s !== 'rush');
  const cart = cartOf(req);
  const item = { t: t.id, a: chosen, amt: clean(req.body.declared_amount, 40), lot: clean(req.body.lot, 40), mfr: clean(req.body.manufacturer, 60) };
  const editing = req.body.replace !== undefined && req.body.replace !== '';
  // An edit replaces the line it was opened for, found by its id. If that line is no longer in the order (removed in
  // another tab), no other sample is touched: the details are added as a new sample and the customer is told so.
  const target = editing ? lineOf(cart, req.body.replace) : null;
  if (target && Number(target.t) === t.id) {
    cart[cart.indexOf(target)] = { ...item, id: target.id };
    req.flash('ok', `${t.name} updated.`);
  } else {
    if (cart.length >= 20) { req.flash('error', 'An order can hold at most 20 samples.'); return res.redirect('/cart'); }
    cart.push({ ...item, id: newLineId() });
    req.flash('ok', editing ? `Your order had changed in the meantime: the sample you were editing is no longer in it, so ${t.name} was added as a new sample.` : `${t.name} added to your order.`);
  }
  req.session.cart = cart;
  res.redirect('/cart');
});
router.post('/cart/remove', (req, res) => {
  const cart = cartOf(req);
  const line = lineOf(cart, req.body.line);
  if (line) cart.splice(cart.indexOf(line), 1);
  else req.flash('ok', 'Your order had changed in the meantime and that sample is no longer in it. Nothing else was removed.');
  req.session.cart = cart;
  res.redirect('/cart');
});
router.get('/cart', (req, res) => {
  const lines = store.cartLines(cartOf(req));
  res.render('cart', { title: 'Your order', lines, subtotal: store.subtotal(lines), addonCount: lines.reduce((n, l) => n + l.addons.length, 0), stats: store.liveStats(), turnaround: turnaroundOfLines(lines), noindex: true });
});

// ---- public results -----------------------------------------------------------------------
router.get('/results', (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 60);
  const all_ = store.certificateRows({ publicOnly: true });
  const needle = q.toLowerCase();
  const rows = q ? all_.filter((r) => `${r.substance} ${r.public_id}`.toLowerCase().includes(needle)) : all_;
  res.render('results', { title: 'Public results', rows, q, total: all_.length, metaDescription: 'Reports that customers chose to publish. Every row opens the original, signed report.' });
});

// ---- content pages ------------------------------------------------------------------------
const pages = { about: 'About', method: 'The lab', 'send-sample': 'Send your sample', faq: 'Questions', terms: 'Terms of service', privacy: 'Privacy' };
for (const [slug, title] of Object.entries(pages)) {
  router.get('/' + slug, (req, res) => res.render('pages/' + slug, { title, spec: certs.SPEC, addons: store.listAddons(), stats: store.liveStats(), example: slug === 'method' || slug === 'faq' ? exampleReport('') : null }));
}
router.get('/quality', (req, res) => res.redirect(301, '/method'));
router.get('/shop', (req, res) => res.redirect(301, '/tests'));

const contactLimit = rateLimiter(5, 60 * 60 * 1000);
router.get('/contact', (req, res) => res.render('pages/contact', { title: 'Contact', form: { order_no: clean(req.query.order, 40), email: req.user ? req.user.email : '' }, sent: req.query.sent === '1' }));
router.post('/contact', async (req, res, next) => {
  try {
    const form = { name: clean(req.body.name, 120), email: clean(req.body.email, 160), message: String(req.body.message || '').trim().slice(0, 4000), order_no: clean(req.body.order_no, 40) };
    const errors = {};                                                        // keyed by field, as on the other forms
    if (req.body.website) return res.redirect('/contact?sent=1');            // honeypot field
    if (!form.name) errors.name = 'Enter a name or alias.';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email)) errors.email = 'Enter a valid email address so we can reply.';
    if (form.message.length < 10) errors.message = 'Write a message of at least 10 characters.';
    if (!Object.keys(errors).length && !contactLimit(req.ip)) errors.form = 'Too many messages from this connection. Try again in an hour.';
    if (Object.keys(errors).length) return res.status(422).render('pages/contact', { title: 'Contact', form, errors, sent: false });
    await mail.sendContact(form);
    res.redirect('/contact?sent=1');
  } catch (e) { next(e); }
});

router.get('/sitemap.xml', (req, res) => {
  const urls = ['/', '/tests', '/verify', '/results', '/track', '/method', '/send-sample', '/about', '/faq', '/contact', '/terms', '/privacy']
    .concat(all('SELECT slug FROM categories').map((c) => '/tests/' + c.slug))
    .concat(all('SELECT slug FROM tests WHERE active = 1').map((t) => '/test/' + t.slug));
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${config.BASE_URL}${u}</loc></url>`).join('\n')}\n</urlset>\n`);
});

module.exports = router;
