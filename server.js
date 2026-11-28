'use strict';
const path = require('path');
const fs = require('fs');
const express = require('express');
const nunjucks = require('nunjucks');
const config = require('./src/config');
const { get, all, settings } = require('./src/db');
const util = require('./src/util');
const images = require('./src/images');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// ---- templates ----------------------------------------------------------------------------
const env = nunjucks.configure(path.join(__dirname, 'src', 'views'), { autoescape: true, express: app, noCache: !config.IS_PROD });
env.addFilter('money', util.money);
env.addFilter('date', util.fmtDate);
env.addFilter('datetime', util.fmtDateTime);
env.addFilter('fixed', (v, n = 2) => (v === null || v === undefined || v === '' ? 'n/a' : Number(v).toFixed(n)));
env.addFilter('min', (arr) => Math.min(...arr.map(Number)));
env.addFilter('max', (arr) => Math.max(...arr.map(Number)));
env.addFilter('pad', (v, n = 2) => String(v).padStart(n, '0'));
env.addFilter('json', (v) => JSON.stringify(v));
env.addFilter('nl2br', (v) => new nunjucks.runtime.SafeString(String(v || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/\n/g, '<br>')));
env.addGlobal('siteImg', images.siteImage);
env.addGlobal('icon', (name, cls) => new nunjucks.runtime.SafeString(require('./src/icons').icon(name, cls)));
app.set('view engine', 'njk');

// ---- security headers ---------------------------------------------------------------------
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://checkout.stripe.com");
  if (config.IS_PROD) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

// ---- static -------------------------------------------------------------------------------
const staticOpts = { maxAge: config.IS_PROD ? '7d' : 0, index: false };
app.use('/static', express.static(path.join(__dirname, 'public'), staticOpts));
app.use('/media/site', express.static(path.join(config.DATA_DIR, 'uploads', 'site'), staticOpts));
const fontDir = path.join(__dirname, 'node_modules', '@fontsource');
app.use('/fonts/geist-var', express.static(path.join(__dirname, 'node_modules', '@fontsource-variable', 'geist', 'files'), { maxAge: '365d', immutable: true, index: false }));
app.use('/fonts/archivo-var', express.static(path.join(__dirname, 'node_modules', '@fontsource-variable', 'archivo', 'files'), { maxAge: '365d', immutable: true, index: false }));
for (const pkg of ['doto', 'geist-sans', 'geist-mono']) {
  app.use(`/fonts/${pkg}`, express.static(path.join(fontDir, pkg, 'files'), { maxAge: '365d', immutable: true, index: false }));
}
// Design prototypes of the redesign directions (static, self-contained).
app.use('/preview', express.static(path.join(__dirname, 'public', 'preview'), { index: 'index.html', maxAge: 0 }));
app.get('/healthz', (req, res) => res.type('text/plain').send('ok'));
app.get('/favicon.ico', (req, res) => res.redirect(301, '/static/img/site/favicon.svg'));
app.get('/robots.txt', (req, res) => res.type('text/plain').send(`User-agent: *\nDisallow: /admin\nDisallow: /cart\nDisallow: /checkout\nDisallow: /order/\nDisallow: /track\nDisallow: /account\nDisallow: /signin\nDisallow: /signup\nDisallow: /forgot\nDisallow: /reset/\nSitemap: ${config.BASE_URL}/sitemap.xml\n`));

// Stripe needs the raw body to check the webhook signature, so it is mounted before the parsers.
app.post('/webhooks/stripe', express.raw({ type: 'application/json', limit: '1mb' }), (req, res, next) => require('./src/routes/checkout').stripeWebhook(req, res, next));

app.use(express.urlencoded({ extended: true, limit: '400kb' }));
app.use(express.json({ limit: '200kb' }));

// ---- session cookie -----------------------------------------------------------------------
const COOKIE = 'lv_session';
app.use((req, res, next) => {
  const cookies = util.parseCookies(req.headers.cookie);
  req.session = util.unpackCookie(cookies[COOKIE]) || {};
  const before = JSON.stringify(req.session);
  const writeHead = res.writeHead;
  res.writeHead = function patched(...args) {
    const after = JSON.stringify(req.session);
    if (after !== before) {
      const attrs = `Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${config.IS_PROD ? '; Secure' : ''}`;
      res.append('Set-Cookie', `${COOKIE}=${encodeURIComponent(util.packCookie(req.session))}; ${attrs}`);
    }
    return writeHead.apply(this, args);
  };
  next();
});

// The signed-in customer, if any. Accounts are optional: every order also works with its order ID alone.
app.use((req, res, next) => {
  req.user = null;
  if (req.session.uid) {
    // The session carries a stamp of the password it was made with, so a new password ends every older session.
    const row = get('SELECT * FROM users WHERE id = ?', req.session.uid);
    if (row && req.session.uv === require('./src/accounts').stamp(row)) req.user = { id: row.id, email: row.email, name: row.name };
    else { delete req.session.uid; delete req.session.uv; }
  }
  next();
});

// Cross-site form posts are rejected: the Origin (or Referer) host must match the Host header.
app.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const src = req.headers.origin || req.headers.referer || '';
  if (!src) return next();
  let host = '';
  try { host = new URL(src).host; } catch { /* malformed header */ }
  if (host && host !== req.headers.host) return res.status(403).send('Cross-site request blocked');
  next();
});

// Latest ledger entries for the status bar, refreshed every 30 s.
let tickerCache = { at: 0, items: [] };
function tickerItems() {
  if (Date.now() - tickerCache.at < 30000) return tickerCache.items;
  const items = require('./src/store').certificateRows({ publicOnly: true, limit: 10 }).filter((r) => r.status === 'active')
    .map((r) => ({ id: r.public_id, name: r.substance, purity: r.purity, sample: !!r.is_demo, verdict: r.verdict }));
  tickerCache = { at: Date.now(), items };
  return items;
}

// ---- per-request template context ---------------------------------------------------------
app.use((req, res, next) => {
  const S = settings();
  const cart = Array.isArray(req.session.cart) ? req.session.cart : [];
  res.locals.S = S;
  res.locals.brand = S.brand_name;
  res.locals.baseUrl = config.BASE_URL;
  res.locals.path = req.path;
  res.locals.cartCount = cart.length;
  res.locals.user = req.user;
  res.locals.latestPublicResults = (limit = 6) => require('./src/store').certificateRows({ publicOnly: true, limit });
  res.locals.navCategories = all('SELECT slug, name FROM categories ORDER BY sort');
  res.locals.flash = req.session.flash || null;
  res.locals.year = new Date().getUTCFullYear();
  res.locals.ticker = tickerItems();
  // The company line and the payment methods on offer, for the footer and the legal and contact pages.
  const company = require('./src/company'), pay = require('./src/payments').methods(S);
  res.locals.company = { line: company.companyLine(S), parts: company.companyParts(S) };
  res.locals.footerPay = [...pay.crypto.map((c) => c.asset), pay.card && 'Card', pay.bank && 'Bank transfer'].filter(Boolean);
  res.locals.hasSampleData = !!get('SELECT 1 AS x FROM certificates WHERE is_demo = 1 LIMIT 1');
  if (req.session.flash) delete req.session.flash;
  req.flash = (type, text) => { req.session.flash = { type, text }; };
  next();
});

// ---- routes -------------------------------------------------------------------------------
app.use(require('./src/routes/site'));
app.use(require('./src/routes/verify'));
app.use(require('./src/routes/checkout').router);
app.use(require('./src/routes/account'));
app.use('/admin', require('./src/routes/admin'));

app.use((req, res) => res.status(404).render('error', { title: 'Page not found', code: 404, message: 'The page you are looking for does not exist or has moved.' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(`[error] ${req.method} ${req.originalUrl}:`, err);
  if (res.headersSent) return;
  res.status(err.status || 500).render('error', { title: 'Something went wrong', code: err.status || 500, message: err.expose ? err.message : 'An unexpected error occurred. Nothing was charged and no order was changed.' });
});

// ---- first boot ---------------------------------------------------------------------------
if (process.env.SEED_ON_FIRST_BOOT !== 'false' && !get('SELECT 1 AS x FROM tests LIMIT 1')) {
  const seed = require('./src/seed');
  const r = seed.seedAll({ samples: process.env.SEED_SAMPLE_CERTIFICATES !== 'false', wallets: process.env.SEED_PLACEHOLDER_WALLETS === 'true' });
  seed.ensureAdmin(process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
  console.log(`[first boot] Seeded ${r.tests} tests, ${r.addons} add-ons and ${r.sampleCertificates} sample reports.`);
}

app.listen(config.PORT, () => {
  console.log('');
  console.log(`  ${settings().brand_name} is running`);
  console.log(`  Site         ${config.BASE_URL}/`);
  console.log(`  Verify       ${config.BASE_URL}/verify`);
  console.log(`  Admin        ${config.BASE_URL}/admin`);
  if (!get('SELECT 1 AS x FROM admin WHERE id = 1')) console.log(`  First-run admin setup: ${config.BASE_URL}/admin/setup  (setup token: ${config.ADMIN_SETUP_TOKEN})`);
  console.log('');
});
