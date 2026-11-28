'use strict';
const path = require('path');
const fs = require('fs');
const express = require('express');
const nunjucks = require('nunjucks');
const config = require('./src/config');
const { get, all, run, settings } = require('./src/db');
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
// Secure cookies and HSTS whenever the public address is HTTPS, whether or not NODE_ENV is set.
const SECURE = config.IS_PROD || config.BASE_URL.startsWith('https://');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://checkout.stripe.com");
  if (SECURE) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

// ---- static -------------------------------------------------------------------------------
const staticOpts = { maxAge: config.IS_PROD ? '7d' : 0, index: false };
const servePublic = express.static(path.join(__dirname, 'public'), staticOpts);
// public/preview (the design mockups) is never served as plain static files, however the path is spelled.
const inPreview = (p) => { try { p = decodeURIComponent(p); } catch { return true; } return /^\/preview(\/|$)/i.test(path.posix.normalize(p.replace(/\\/g, '/'))); };
app.use('/static', (req, res, next) => (inPreview(req.path) ? next() : servePublic(req, res, next)));
app.use('/media/site', express.static(path.join(config.DATA_DIR, 'uploads', 'site'), staticOpts));
const fontDir = path.join(__dirname, 'node_modules', '@fontsource');
app.use('/fonts/geist-var', express.static(path.join(__dirname, 'node_modules', '@fontsource-variable', 'geist', 'files'), { maxAge: '365d', immutable: true, index: false }));
app.use('/fonts/archivo-var', express.static(path.join(__dirname, 'node_modules', '@fontsource-variable', 'archivo', 'files'), { maxAge: '365d', immutable: true, index: false }));
for (const pkg of ['doto', 'geist-sans', 'geist-mono']) {
  app.use(`/fonts/${pkg}`, express.static(path.join(fontDir, pkg, 'files'), { maxAge: '365d', immutable: true, index: false }));
}
// Design prototypes of the redesign directions (static, self-contained). Made-up figures: kept out of search engines,
// and not served at all in production (NODE_ENV=production), where /preview answers 404.
if (!config.IS_PROD) app.use('/preview', (req, res, next) => { res.setHeader('X-Robots-Tag', 'noindex, nofollow'); next(); }, express.static(path.join(__dirname, 'public', 'preview'), { index: 'index.html', maxAge: 0 }));
app.get('/healthz', (req, res) => res.type('text/plain').send('ok'));
app.get('/favicon.ico', (req, res) => res.redirect(301, '/static/img/site/favicon.svg'));
app.get('/robots.txt', (req, res) => res.type('text/plain').send(`User-agent: *\nDisallow: /admin\nDisallow: /cart\nDisallow: /checkout\nDisallow: /order/\nDisallow: /track?\nDisallow: /account\nDisallow: /signin\nDisallow: /signup\nDisallow: /forgot\nDisallow: /reset/\nDisallow: /preview\nSitemap: ${config.BASE_URL}/sitemap.xml\n`));

// Stripe needs the raw body to check the webhook signature, so it is mounted before the parsers.
app.post('/webhooks/stripe', express.raw({ type: 'application/json', limit: '1mb' }), (req, res, next) => require('./src/routes/checkout').stripeWebhook(req, res, next));

app.use(express.urlencoded({ extended: true, limit: '400kb' }));
// A form field is a string, or a list of strings for a repeated name; anything else is dropped (src/util.js).
// The admin's multipart forms get the same filter after multer.
app.use((req, res, next) => { util.stringFields(req.body); next(); });

// ---- sessions -----------------------------------------------------------------------------
// The cookie carries only a random session ID with its signature; the data lives in the sessions table, under
// the SHA-256 of the ID. req.session is a plain object and is saved when it changed. A session ends after 30 days
// without a visit (the admin part of it after 12 hours, see src/routes/admin.js); signing in moves it to a new
// ID, signing out deletes it.
const COOKIE = 'lv_session';
const SESSION_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
const TOUCH_MS = 60 * 60 * 1000;                           // a visit extends the session at most once an hour
const cookieFor = (id) => `${COOKIE}=${encodeURIComponent(util.signValue(id))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_IDLE_MS / 1000}${SECURE ? '; Secure' : ''}`;
const clearCookie = `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${SECURE ? '; Secure' : ''}`;
const sessionKey = (id) => util.sha256(`session:${id}`);
// New rows per connection, so a script cannot fill the disk. High enough for many guests behind one address (an
// office, a carrier's NAT); a guest who arrives after it is used up is told so (see /cart/add below), not dropped.
const NEW_SESSIONS_MAX = 1000;
const newSessions = util.rateLimiter(NEW_SESSIONS_MAX, 10 * 60 * 1000);
let newSessionsWarned = 0;
function sessionsFull() {                                  // logged once per window; the address itself is not logged
  if (Date.now() - newSessionsWarned < 10 * 60 * 1000) return;
  newSessionsWarned = Date.now();
  console.warn(`[sessions] A connection started ${NEW_SESSIONS_MAX} sessions in 10 minutes; new visitors from it get none for now.`);
}
const newSessionAllowed = (ip) => newSessions(ip) || (sessionsFull(), false);
function loadSession(id) {
  if (!/^[A-Za-z0-9_-]{32}$/.test(id)) return null;
  const row = get('SELECT data, updated_at, expires_at FROM sessions WHERE id = ?', sessionKey(id));
  if (!row) return null;
  if (row.expires_at < Date.now()) { run('DELETE FROM sessions WHERE id = ?', sessionKey(id)); return null; }
  let data = null;
  try { data = JSON.parse(row.data); } catch { /* unreadable: start afresh */ }
  return data && typeof data === 'object' && !Array.isArray(data) ? { data, updatedAt: row.updated_at } : null;
}
// A new ID gets a new row; an existing one is only updated, so a request still under way when its session was
// signed out cannot bring the row back.
function saveSession(id, json, isNew) {
  const t = Date.now();
  if (isNew) run('INSERT INTO sessions (id, data, created_at, updated_at, expires_at) VALUES (?,?,?,?,?)', sessionKey(id), json, t, t, t + SESSION_IDLE_MS);
  else run('UPDATE sessions SET data = ?, updated_at = ?, expires_at = ? WHERE id = ?', json, t, t + SESSION_IDLE_MS, sessionKey(id));
}
const touchSession = (id) => { const t = Date.now(); run('UPDATE sessions SET updated_at = ?, expires_at = ? WHERE id = ?', t, t + SESSION_IDLE_MS, sessionKey(id)); };
const dropSession = (id) => run('DELETE FROM sessions WHERE id = ?', sessionKey(id));
const pruneSessions = () => run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
pruneSessions();
setInterval(pruneSessions, TOUCH_MS).unref();

app.use((req, res, next) => {
  const raw = util.parseCookies(req.headers.cookie)[COOKIE];
  let id = util.unsignValue(raw);
  const found = id ? loadSession(id) : null;
  if (!found) id = '';
  req.session = found ? found.data : {};
  let before = JSON.stringify(req.session);
  let ended = '';                                          // the ID that is deleted when the response goes out
  let moved = false;
  // Signing in: the same data under a new ID, so an ID planted in the browser beforehand is worth nothing.
  req.regenerateSession = () => { if (id) ended = id; id = ''; moved = true; before = null; };
  // Signing out: the row is deleted; whatever is set afterwards (the flash message) starts a new session.
  req.destroySession = () => { if (id) ended = id; id = ''; moved = false; req.session = {}; before = '{}'; };
  // Whether what this request stores can be kept: false only for a visitor without a session while this connection
  // has used up its new sessions.
  req.canKeepSession = () => !!id || moved || !newSessions.blocked(req.ip) || (sessionsFull(), false);
  const writeHead = res.writeHead;
  res.writeHead = function patched(...args) {
    if (ended) { dropSession(ended); ended = ''; }
    const after = JSON.stringify(req.session);
    let issue = false;
    if (after === '{}') {
      if (id) { dropSession(id); id = ''; }                // nothing left to keep
    } else if (after !== before) {
      if (id) saveSession(id, after, false);
      else if (moved || newSessionAllowed(req.ip)) { id = util.token(24); saveSession(id, after, true); issue = true; }
      if (id && found && Date.now() - found.updatedAt > TOUCH_MS) issue = true;
    } else if (id && Date.now() - found.updatedAt > TOUCH_MS) {
      touchSession(id); issue = true;                      // a fresh Max-Age, so the browser keeps it as long as the server
    }
    if (issue) res.append('Set-Cookie', cookieFor(id));
    else if (raw && !id) res.append('Set-Cookie', clearCookie);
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

// Cross-site form posts are rejected. A browser marks them with Sec-Fetch-Site, and its Origin (or Referer) must
// name this host, as the Host header or the public address (BASE_URL) has it, so a proxy that does not pass the
// original Host still works: "null" (a page with no-referrer, a sandboxed frame, a data: URL) or anything unreadable
// does not. A request with neither header comes from a non-browser client and is let through. A refused post gets
// the site's error page once the template context is ready (below), and changes nothing.
const PUBLIC_HOST = (() => { try { return new URL(config.BASE_URL).host; } catch { return ''; } })();
app.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const blocked = () => { req.crossSite = true; next(); };
  if (req.headers['sec-fetch-site'] === 'cross-site') return blocked();
  const src = req.headers.origin || req.headers.referer || '';
  if (!src) return next();
  let host = '';
  try { host = new URL(src).host; } catch { /* malformed header */ }
  if (!host || (host !== req.headers.host && host !== PUBLIC_HOST)) return blocked();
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
  if (req.session.flash && !req.crossSite) delete req.session.flash;
  req.flash = (type, text) => { req.session.flash = { type, text }; };
  next();
});

// A cross-site post refused above gets the site's error page; nothing in the session changes.
app.use((req, res, next) => {
  if (!req.crossSite) return next();
  res.locals.flash = null;                                 // a waiting message stays for the next page
  res.status(403).render('error', { title: 'Form not accepted', code: 403, noindex: true, message: 'This form was not sent from a page of this site, so nothing was changed. Open the page on this site, reload it and send the form again.' });
});
// A new visitor's first sample needs a session. When this connection has used up its new sessions (above), the
// visitor is told so instead of finding an empty order.
app.post('/cart/add', (req, res, next) => {
  if (req.canKeepSession()) return next();
  res.set('Retry-After', '600');
  res.status(429).render('error', { title: 'Try again in a few minutes', code: 429, noindex: true, message: 'Too many new visitors came from this connection in the last few minutes, so the sample was not added to an order. Wait a few minutes and add it again.' });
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
  console.log(`[first boot] Seeded ${r.tests} tests, ${r.addons} add-ons and ${r.sampleCertificates} sample reports${r.exampleOrder ? `, and the example order ${r.exampleOrder}` : ''}.`);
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
