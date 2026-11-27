'use strict';
const express = require('express');
const router = express.Router();
const config = require('../config');
const { get, all, setting } = require('../db');
const store = require('../store');
const certs = require('../certs');
const mail = require('../mail');
const { rateLimiter } = require('../util');

router.get('/', (req, res) => {
  const featuredSlugs = ['retatrutide', 'tirzepatide', 'bpc-157', 'semaglutide', 'glp-1-blind-test', 'tb-500', 'blind-peptide-screening', 'ghk-cu'];
  const featured = featuredSlugs.map((s) => store.getTest(s)).filter(Boolean);
  const categories = all(`SELECT c.*, (SELECT COUNT(*) FROM tests t WHERE t.category_id = c.id AND t.active = 1) AS n FROM categories c ORDER BY c.sort`);
  const latest = store.certificateRows({ publicOnly: true, limit: 6 });
  const hero = latest.find((c) => c.status === 'active') || null;
  res.render('home', { title: null, featured, categories, latest, hero, stats: store.liveStats(), addons: store.listAddons() });
});

// ---- test catalog -------------------------------------------------------------------------
function catalogPage(req, res) {
  const category = req.params.category || '';
  const cat = category ? get('SELECT * FROM categories WHERE slug = ?', category) : null;
  if (category && !cat) return res.status(404).render('error', { title: 'Category not found', code: 404, message: 'That category does not exist.' });
  const q = String(req.query.q || '').trim().slice(0, 60);
  const sort = String(req.query.sort || '');
  const items = store.listTests({ category, q });
  if (sort === 'price-asc') items.sort((a, b) => a.price_cents - b.price_cents);
  else if (sort === 'price-desc') items.sort((a, b) => b.price_cents - a.price_cents);
  else if (sort === 'name') items.sort((a, b) => a.name.localeCompare(b.name));
  const categories = all(`SELECT c.*, (SELECT COUNT(*) FROM tests t WHERE t.category_id = c.id AND t.active = 1) AS n FROM categories c ORDER BY c.sort`);
  res.render('tests', { title: cat ? cat.name : q ? `Search: ${q}` : 'Tests', cat, q, sort, items, categories, total: items.length });
}
router.get('/tests', catalogPage);
router.get('/tests/:category', catalogPage);

router.get('/test/:slug', (req, res) => {
  const t = store.getTest(req.params.slug);
  if (!t) return res.status(404).render('error', { title: 'Test not found', code: 404, message: 'This analysis is not in the catalog.' });
  const related = store.listTests({ category: t.category_slug }).filter((r) => r.id !== t.id).slice(0, 4);
  res.render('test', { title: `${t.name} analysis`, t, addons: store.listAddons(), related, metaDescription: t.summary });
});

// ---- cart: a list of samples, each with its test and add-ons --------------------------------
const clean = (v, n) => String(v || '').trim().replace(/\s+/g, ' ').slice(0, n);
router.post('/cart/add', (req, res) => {
  const t = get('SELECT * FROM tests WHERE id = ? AND active = 1', parseInt(req.body.test_id, 10));
  if (!t) { req.flash('error', 'That analysis is not available.'); return res.redirect('/tests'); }
  const valid = store.listAddons().map((a) => a.slug);
  let chosen = req.body.addons || [];
  if (!Array.isArray(chosen)) chosen = [chosen];
  chosen = chosen.filter((s) => valid.includes(s));
  if (chosen.includes('rush') && chosen.includes('sterility')) chosen = chosen.filter((s) => s !== 'rush');
  const cart = Array.isArray(req.session.cart) ? req.session.cart : [];
  if (cart.length >= 20) { req.flash('error', 'An order can hold at most 20 samples.'); return res.redirect('/cart'); }
  cart.push({ t: t.id, a: chosen, amt: clean(req.body.declared_amount, 40), lot: clean(req.body.lot, 40), mfr: clean(req.body.manufacturer, 60) });
  req.session.cart = cart;
  req.flash('ok', `${t.name} added to your order.`);
  res.redirect('/cart');
});
router.post('/cart/remove', (req, res) => {
  const cart = Array.isArray(req.session.cart) ? req.session.cart : [];
  const i = parseInt(req.body.index, 10);
  if (i >= 0 && i < cart.length) cart.splice(i, 1);
  req.session.cart = cart;
  res.redirect('/cart');
});
router.get('/cart', (req, res) => {
  const lines = store.cartLines(req.session.cart);
  res.render('cart', { title: 'Your order', lines, subtotal: store.subtotal(lines) });
});

// ---- public results -----------------------------------------------------------------------
router.get('/results', (req, res) => res.render('results', { title: 'Public results', rows: store.certificateRows({ publicOnly: true }) }));

// ---- content pages ------------------------------------------------------------------------
const pages = { about: 'About', method: 'Method', 'send-sample': 'Send your sample', faq: 'Questions', terms: 'Terms of service', privacy: 'Privacy' };
for (const [slug, title] of Object.entries(pages)) {
  router.get('/' + slug, (req, res) => res.render('pages/' + slug, { title, spec: certs.SPEC, addons: store.listAddons(), stats: store.liveStats() }));
}
router.get('/quality', (req, res) => res.redirect(301, '/method'));
router.get('/shop', (req, res) => res.redirect(301, '/tests'));

const contactLimit = rateLimiter(5, 60 * 60 * 1000);
router.get('/contact', (req, res) => res.render('pages/contact', { title: 'Contact', form: {}, sent: req.query.sent === '1' }));
router.post('/contact', async (req, res, next) => {
  try {
    const form = { name: clean(req.body.name, 120), email: clean(req.body.email, 160), message: String(req.body.message || '').trim().slice(0, 4000), order_no: clean(req.body.order_no, 40) };
    const errors = [];
    if (req.body.website) return res.redirect('/contact?sent=1');            // honeypot field
    if (!form.name) errors.push('Enter a name or alias.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email)) errors.push('Enter a valid email address so we can reply.');
    if (form.message.length < 10) errors.push('Write a message of at least 10 characters.');
    if (!errors.length && !contactLimit(req.ip)) errors.push('Too many messages from this connection. Try again in an hour.');
    if (errors.length) return res.status(422).render('pages/contact', { title: 'Contact', form, errors, sent: false });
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
