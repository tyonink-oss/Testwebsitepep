'use strict';
const express = require('express');
const router = express.Router();
const config = require('../config');
const { get, all, setting } = require('../db');
const store = require('../store');
const certs = require('../certs');
const qr = require('../qr');
const mail = require('../mail');
const { rateLimiter } = require('../util');

router.get('/', (req, res) => {
  const featuredSlugs = ['retatrutide', 'bpc-157', 'tirzepatide', 'ghk-cu', 'semaglutide', 'ipamorelin', 'tb-500', 'epitalon'];
  const featured = featuredSlugs.map((s) => store.getProduct(s)).filter(Boolean).slice(0, 8);
  const latest = all(`SELECT c.public_id FROM certificates c WHERE c.status = 'active' ORDER BY c.created_at DESC LIMIT 6`)
    .map((r) => certs.loadCertificate(r.public_id)).filter((c) => c && c.chainValid);
  const categories = all(`SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.active = 1) AS n FROM categories c ORDER BY c.sort`);
  res.render('home', { title: null, featured: featured.length ? featured : store.listProducts().slice(0, 8), latest, categories, stats: store.liveStats(), hero: featured[0] });
});

function shopPage(req, res) {
  const category = req.params.category || '';
  const cat = category ? get('SELECT * FROM categories WHERE slug = ?', category) : null;
  if (category && !cat) return res.status(404).render('error', { title: 'Category not found', code: 404, message: 'That category does not exist.' });
  const q = String(req.query.q || '').trim().slice(0, 60);
  const sort = String(req.query.sort || '');
  const stock = req.query.stock === '1';
  let items = store.listProducts({ category, q, sort });
  if (stock) items = items.filter((p) => p.in_stock);
  res.render('shop', { title: cat ? cat.name : q ? `Search: ${q}` : 'Catalog', cat, q, sort, stock, items, total: items.length });
}
router.get('/shop', shopPage);
router.get('/shop/:category', shopPage);

router.get('/product/:slug', (req, res) => {
  const p = store.getProduct(req.params.slug);
  if (!p) return res.status(404).render('error', { title: 'Product not found', code: 404, message: 'This product is not in the catalog.' });
  const cert = p.kind === 'peptide' ? certs.currentForProduct(p.id) : null;
  const history = all(`SELECT c.public_id, c.status, c.is_demo, b.batch_no, b.tested_on FROM certificates c JOIN batches b ON b.id = c.batch_id WHERE b.product_id = ? ORDER BY b.tested_on DESC, c.id DESC LIMIT 6`, p.id);
  const related = store.listProducts({ category: p.category_slug }).filter((r) => r.id !== p.id).slice(0, 4);
  const verifyUrl = cert ? `${config.BASE_URL}/verify/${cert.cert.public_id}` : '';
  const firstAvail = p.variants.find((v) => v.stock > 0);
  res.render('product', { title: p.name, p, firstAvailable: firstAvail ? firstAvail.id : 0, cert, history, related, verifyUrl, verifyQr: cert ? qr.svg(verifyUrl) : '', metaDescription: p.summary });
});

// ---- cart ---------------------------------------------------------------------------------
router.post('/cart/add', (req, res) => {
  const vid = parseInt(req.body.variant_id, 10);
  const qty = Math.max(1, Math.min(parseInt(req.body.qty, 10) || 1, 50));
  const v = get('SELECT v.*, p.name AS product_name, p.slug FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ? AND v.active = 1 AND p.active = 1', vid);
  const wantsJson = (req.headers.accept || '').includes('application/json');
  if (!v || v.stock < 1) {
    if (wantsJson) return res.status(409).json({ ok: false, message: 'This size is out of stock.' });
    req.flash('error', 'This size is out of stock.'); return res.redirect('back');
  }
  const cart = req.session.cart || {};
  const next = Math.min((Number(cart[vid]) || 0) + qty, v.stock, 50);
  cart[vid] = next;
  req.session.cart = cart;
  const count = Object.values(cart).reduce((n, q) => n + Number(q), 0);
  if (wantsJson) return res.json({ ok: true, count, message: `${v.product_name} ${v.label} added to cart` });
  req.flash('ok', `${v.product_name} ${v.label} added to cart.`);
  res.redirect('/cart');
});
router.post('/cart/update', (req, res) => {
  const cart = req.session.cart || {};
  const vid = String(parseInt(req.body.variant_id, 10));
  const qty = parseInt(req.body.qty, 10);
  if (cart[vid] !== undefined) {
    if (!qty || qty < 1) delete cart[vid]; else cart[vid] = Math.min(qty, 50);
  }
  req.session.cart = cart;
  res.redirect('/cart');
});
router.get('/cart', (req, res) => {
  const lines = store.cartLines(req.session.cart);
  // keep the session in step with what is actually purchasable
  const clean = {}; for (const l of lines) clean[l.variant.id] = l.qty;
  req.session.cart = clean;
  res.render('cart', { title: 'Cart', lines, totals: store.totals(lines) });
});

// ---- content pages ------------------------------------------------------------------------
const pages = {
  about: 'About', quality: 'Quality & testing', shipping: 'Shipping & delivery', faq: 'Questions', terms: 'Terms of sale', privacy: 'Privacy', 'research-use': 'Research use policy',
};
for (const [slug, title] of Object.entries(pages)) {
  router.get('/' + slug, (req, res) => res.render('pages/' + slug, { title, spec: certs.SPEC, shipFlat: parseInt(setting('shipping_flat_cents'), 10) || 0, shipFree: parseInt(setting('shipping_free_over_cents'), 10) || 0 }));
}

const contactLimit = rateLimiter(5, 60 * 60 * 1000);
router.get('/contact', (req, res) => res.render('pages/contact', { title: 'Contact', form: {}, sent: req.query.sent === '1' }));
router.post('/contact', async (req, res, next) => {
  try {
    const form = { name: String(req.body.name || '').trim().slice(0, 120), email: String(req.body.email || '').trim().slice(0, 160), message: String(req.body.message || '').trim().slice(0, 4000), order_no: String(req.body.order_no || '').trim().slice(0, 40) };
    const errors = [];
    if (req.body.website) return res.redirect('/contact?sent=1');            // honeypot field
    if (!form.name) errors.push('Enter your name.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email)) errors.push('Enter a valid email address.');
    if (form.message.length < 10) errors.push('Write a message of at least 10 characters.');
    if (!errors.length && !contactLimit(req.ip)) errors.push('Too many messages from this connection. Try again in an hour.');
    if (errors.length) return res.status(422).render('pages/contact', { title: 'Contact', form, errors, sent: false });
    await mail.sendContact(form);
    res.redirect('/contact?sent=1');
  } catch (e) { next(e); }
});

router.get('/sitemap.xml', (req, res) => {
  const urls = ['/', '/shop', '/verify', '/certificates', '/about', '/quality', '/shipping', '/faq', '/contact', '/terms', '/privacy', '/research-use']
    .concat(all('SELECT slug FROM categories').map((c) => '/shop/' + c.slug))
    .concat(all('SELECT slug FROM products WHERE active = 1').map((p) => '/product/' + p.slug));
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${config.BASE_URL}${u}</loc></url>`).join('\n')}\n</urlset>\n`);
});

module.exports = router;
