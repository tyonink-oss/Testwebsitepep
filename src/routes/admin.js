'use strict';
// Admin area: one administrator, no public accounts. Mounted at /admin.
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const config = require('../config');
const { get, all, run, tx, now, setting, settings, setSetting, audit, DEFAULTS } = require('../db');
const util = require('../util');
const orders = require('../orders');
const certs = require('../certs');
const mail = require('../mail');
const seed = require('../seed');
const payments = require('../payments');
const store = require('../store');
const qr = require('../qr');
const { buildTrace, layout, svgPath } = require('../chromatogram');

const router = express.Router();

// ---- small helpers ------------------------------------------------------------------------
const SESSION_MS = 12 * 60 * 60 * 1000;
const clean = (v, n = 200) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, n);
const text = (v, n = 4000) => String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, n);
const int = (v, d = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
const today = () => now().slice(0, 10);
function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
const log = (req, action, entity = '', id = '', detail = '') => audit(req.admin.email, action, entity, id, detail, req.ip);
const fail = (res, code, title, message) => res.status(code).render('admin/error', { title, code, message });
const notFound = (res, what = 'That record') => fail(res, 404, 'Not found', `${what} does not exist.`);
const likeTerm = (s) => `%${String(s).replace(/[\\%_]/g, '\\$&')}%`;

// Only local admin paths are accepted as a return target.
const localPath = (p, fallback) => (typeof p === 'string' && /^\/admin(\/[A-Za-z0-9\-_.~/?=&%+]*)?$/.test(p) && !p.includes('//') ? p : fallback);

function pageOf(req, per = 50) {
  const p = Math.min(100000, Math.max(1, int(req.query.page, 1)));
  return { p, per, offset: (p - 1) * per };
}
function pager(req, total, p, per) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(req.query)) if (k !== 'page' && typeof v === 'string' && v !== '') u.set(k, v);
  const base = u.toString();
  return { page: p, pages: Math.max(1, Math.ceil(total / per)), total, per, qs: base ? `${base}&` : '' };
}

// "175", "175.5", "1,250.00", "$90" -> cents. Returns null when it is not an amount.
function parseDollars(v) {
  let s = String(v ?? '').trim().replace(/^\$/, '').replace(/\s+/g, '');
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) s = s.replace(/,/g, '');
  else if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const cents = Math.round(parseFloat(s) * 100);
  return cents >= 0 && cents <= 100000000 ? cents : null;
}
const dollars = (cents) => (Number(cents || 0) / 100).toFixed(2);

// ---- authentication -----------------------------------------------------------------------
const adminRow = () => get('SELECT * FROM admin WHERE id = 1');
// Ties a session to the current password: changing the password ends every other session.
const stamp = (a) => util.sha256(a.pass_hash).slice(0, 12);
function startSession(req, a) {
  req.session.adm = { exp: Date.now() + SESSION_MS, csrf: util.token(18), v: stamp(a) };
}
function currentAdmin(req) {
  const s = req.session && req.session.adm;
  if (!s || typeof s !== 'object' || typeof s.exp !== 'number' || s.exp < Date.now() || typeof s.csrf !== 'string' || s.csrf.length < 16) return null;
  const a = adminRow();
  if (!a || s.v !== stamp(a)) return null;
  return a;
}

// Five failed attempts per 15 minutes and address; a successful sign-in clears the counter.
const LOGIN_MAX = 5, LOGIN_WINDOW = 15 * 60 * 1000;
const loginFails = new Map();
function lockedOut(ip) {
  const e = loginFails.get(ip);
  if (!e) return false;
  if (Date.now() > e.reset) { loginFails.delete(ip); return false; }
  return e.n >= LOGIN_MAX;
}
function countFail(ip) {
  const t = Date.now();
  const e = loginFails.get(ip);
  if (!e || t > e.reset) loginFails.set(ip, { n: 1, reset: t + LOGIN_WINDOW });
  else e.n += 1;
  if (loginFails.size > 5000) for (const [k, v] of loginFails) if (t > v.reset) loginFails.delete(k);
}
const setupLimit = util.rateLimiter(10, 15 * 60 * 1000);
const LOCK_MSG = 'Too many failed attempts from this connection. Wait 15 minutes and try again.';

router.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.locals.labels = orders.LABELS;
  res.locals.apath = req.path;
  next();
});

router.get('/setup', (req, res) => {
  if (adminRow()) return res.redirect('/admin/login');
  res.render('admin/setup', { title: 'First-run setup', form: {}, errors: [] });
});
router.post('/setup', (req, res, next) => {
  try {
    if (adminRow()) return res.redirect('/admin/login');
    const email = clean(req.body.email, 160).toLowerCase();
    const password = String(req.body.password || '');
    const errors = [];
    if (!setupLimit(req.ip)) errors.push(LOCK_MSG);
    else {
      if (!safeEqual(String(req.body.token || '').trim(), config.ADMIN_SETUP_TOKEN)) errors.push('The setup token is not correct. It is printed in the server log at start-up.');
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) errors.push('Enter a valid email address.');
      if (password.length < 10) errors.push('The password needs at least 10 characters.');
      if (password.length > 200) errors.push('The password is too long.');
      if (password !== String(req.body.password2 || '')) errors.push('The two passwords do not match.');
    }
    if (errors.length) return res.status(422).render('admin/setup', { title: 'First-run setup', form: { email }, errors });
    try { run('INSERT INTO admin (id, email, pass_hash, created_at) VALUES (1, ?, ?, ?)', email, util.hashPassword(password), now()); }
    catch { return res.redirect('/admin/login'); }
    audit(email, 'admin.setup', 'admin', '1', 'Administrator account created', req.ip);
    startSession(req, adminRow());
    req.flash('ok', 'The administrator account is ready. Turn on two-factor sign-in under Security.');
    res.redirect('/admin');
  } catch (e) { next(e); }
});

router.get('/login', (req, res) => {
  const a = adminRow();
  if (!a) return res.redirect('/admin/setup');
  if (currentAdmin(req)) return res.redirect('/admin');
  res.render('admin/login', { title: 'Sign in', needCode: !!a.totp_enabled, form: {}, next: localPath(req.query.next, '') });
});
router.post('/login', (req, res, next) => {
  try {
    const a = adminRow();
    if (!a) return res.redirect('/admin/setup');
    const nextUrl = localPath(req.body.next, '');
    const view = (status, error, email = '') => res.status(status).render('admin/login', { title: 'Sign in', needCode: !!a.totp_enabled, form: { email }, error, next: nextUrl });
    if (lockedOut(req.ip)) return view(429, LOCK_MSG);
    const email = clean(req.body.email, 160).toLowerCase();
    const password = String(req.body.password || '').slice(0, 200);
    const passOk = util.checkPassword(password, a.pass_hash);
    const credOk = passOk && safeEqual(email, a.email);
    const ok = credOk && (!a.totp_enabled || util.totpVerify(a.totp_secret, req.body.code));
    if (!ok) {
      countFail(req.ip);
      // The typed values are deliberately not recorded: a password typed into the wrong field must not reach the log.
      audit('anonymous', 'admin.login_failed', 'admin', '1', credOk ? 'Second factor rejected' : 'Credentials rejected', req.ip);
      return view(401, a.totp_enabled ? 'Email, password or code not accepted.' : 'Email or password not accepted.', credOk ? email : '');
    }
    loginFails.delete(req.ip);
    startSession(req, a);
    audit(a.email, 'admin.login', 'admin', '1', a.totp_enabled ? 'Password and code' : 'Password', req.ip);
    res.redirect(nextUrl || '/admin');
  } catch (e) { next(e); }
});

// Everything below needs a valid, unexpired session.
router.use((req, res, next) => {
  const a = currentAdmin(req);
  if (!a) {
    if (req.session.adm) delete req.session.adm;
    if (!adminRow()) return res.redirect('/admin/setup');
    return res.redirect(req.method === 'GET' && req.path !== '/' ? `/admin/login?next=${encodeURIComponent(req.originalUrl)}` : '/admin/login');
  }
  req.admin = a;
  res.locals.admin = { email: a.email, totp: !!a.totp_enabled };
  res.locals.csrf = req.session.adm.csrf;
  next();
});
// CSRF: every POST carries the session token, in the body or (multipart forms) in the query string.
router.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const sent = (req.body && typeof req.body._csrf === 'string' && req.body._csrf) || (typeof req.query._csrf === 'string' && req.query._csrf) || '';
  if (!safeEqual(sent, req.session.adm.csrf)) return fail(res, 403, 'Request rejected', 'The form token is missing or out of date. Go back, reload the page and send the form again.');
  next();
});

router.post('/logout', (req, res) => {
  log(req, 'admin.logout', 'admin', '1');
  delete req.session.adm;
  res.redirect('/admin/login');
});

// ---- dashboard ----------------------------------------------------------------------------
const OPEN_SQL = "status NOT IN ('cancelled','refunded','certificate_issued')";
const LAB_STATUSES = ['received', 'in_analysis', 'analysis_complete'];

function revenueSince(sinceIso) {
  return get(`SELECT COALESCE(SUM(o.total_cents), 0) AS cents, COUNT(*) AS n FROM orders o
    JOIN (SELECT order_id, MIN(at) AS at FROM order_events WHERE status = 'paid' GROUP BY order_id) p ON p.order_id = o.id
    WHERE o.status NOT IN ('refunded','cancelled') AND p.at >= ?`, sinceIso);
}
function setupChecklist(S, a) {
  const m = payments.methods(S);
  const demo = get('SELECT COUNT(*) AS n FROM certificates WHERE is_demo = 1').n;
  return {
    demo,
    items: [
      { ok: !!(S.company_name && S.company_address && S.contact_email), label: 'Company details', todo: 'Company name, address or contact email is missing. The public pages show "coming soon" until they are filled in.', href: '/admin/settings#company' },
      { ok: !!S.lab_address, label: 'Laboratory shipping address', todo: 'Customers cannot be told where to send samples.', href: '/admin/settings#laboratory' },
      { ok: m.any, label: 'Payment method', todo: 'No payment method is available, so nobody can check out.', href: '/admin/settings#payments' },
      { ok: S.wallets_are_placeholders !== '1', label: 'Wallet addresses', todo: 'The wallet addresses are still placeholders. Payments sent to them are lost.', href: '/admin/settings#payments' },
      { ok: !!S.smtp_host, label: 'Outgoing mail (SMTP)', todo: 'SMTP is not configured. Messages are only stored in the outbox and never reach the customer.', href: '/admin/settings#mail' },
      { ok: !!a.totp_enabled, label: 'Two-factor sign-in', todo: 'The admin account is protected by a password only.', href: '/admin/security' },
      { ok: demo === 0, label: 'Sample certificates', todo: `${demo} sample certificate${demo === 1 ? ' is' : 's are'} still present. Remove them before real results are published.`, purge: true },
    ],
  };
}

router.get('/', (req, res) => {
  const S = settings();
  const byStatus = {};
  for (const r of all('SELECT status, COUNT(*) AS n FROM orders GROUP BY status')) byStatus[r.status] = r.n;
  const d = new Date();
  const dayStart = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
  const live = store.liveStats();
  const check = setupChecklist(S, req.admin);
  res.render('admin/dashboard', {
    title: 'Dashboard',
    open: get(`SELECT COUNT(*) AS n FROM orders WHERE ${OPEN_SQL}`).n,
    stages: ['awaiting_payment', 'paid', 'in_transit', 'received', 'in_analysis', 'analysis_complete'].map((s) => ({ status: s, n: byStatus[s] || 0 })),
    revenue: { today: revenueSince(dayStart), month: revenueSince(new Date(Date.now() - 30 * 86400000).toISOString()), all: revenueSince('') },
    turnaround: live.turnaround, target: live.target,
    recent: all(`SELECT o.*, (SELECT COUNT(*) FROM order_samples WHERE order_id = o.id) AS n_samples FROM orders o ORDER BY o.id DESC LIMIT 8`),
    latestCerts: store.certificateRows({ limit: 6 }),
    realCerts: live.analysed,
    check, todo: check.items.filter((i) => !i.ok).length,
  });
});

router.post('/samples/purge', (req, res, next) => {
  try {
    const files = all("SELECT lab_report_file AS f FROM certificates WHERE is_demo = 1 AND lab_report_file != ''").map((r) => r.f);
    const n = seed.purgeSampleData();
    for (const f of files) removeReportFile(f);
    log(req, 'samples.purge', 'certificate', '', `${n} sample certificates removed`);
    req.flash('ok', `${n} sample certificate${n === 1 ? '' : 's'} removed.`);
    res.redirect(localPath(req.body.back, '/admin'));
  } catch (e) { next(e); }
});

// ---- orders -------------------------------------------------------------------------------
function orderFilter(query) {
  const status = query.status === 'open' || orders.STATUSES.includes(query.status) ? query.status : '';
  const q = clean(query.q, 80);
  let where = '1 = 1';
  const params = [];
  if (status === 'open') where += ` AND o.${OPEN_SQL}`;
  else if (status) { where += ' AND o.status = ?'; params.push(status); }
  if (q) { where += " AND (o.order_no LIKE ? ESCAPE '\\' OR o.email LIKE ? ESCAPE '\\')"; params.push(likeTerm(q.replace(/\s+/g, '')), likeTerm(q)); }
  return { status, q, where, params };
}
const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;                // spreadsheet formula injection
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

router.get('/orders', (req, res) => {
  const f = orderFilter(req.query);
  const { p, per, offset } = pageOf(req);
  const total = get(`SELECT COUNT(*) AS n FROM orders o WHERE ${f.where}`, ...f.params).n;
  const rows = all(`SELECT o.*, (SELECT COUNT(*) FROM order_samples WHERE order_id = o.id) AS n_samples,
      (SELECT GROUP_CONCAT(test_name, ', ') FROM order_samples WHERE order_id = o.id) AS tests
    FROM orders o WHERE ${f.where} ORDER BY o.id DESC LIMIT ? OFFSET ?`, ...f.params, per, offset);
  const u = new URLSearchParams();
  if (f.status) u.set('status', f.status);
  if (f.q) u.set('q', f.q);
  res.render('admin/orders', { title: 'Orders', rows, f, statuses: orders.STATUSES, pg: pager(req, total, p, per), exportQs: u.toString() });
});

router.get('/orders.csv', (req, res) => {
  const f = orderFilter(req.query);
  const rows = all(`SELECT o.*, (SELECT GROUP_CONCAT(sample_code || ' ' || test_name, '; ') FROM order_samples WHERE order_id = o.id) AS samples
    FROM orders o WHERE ${f.where} ORDER BY o.id DESC`, ...f.params);
  const head = ['order_no', 'created_at', 'status', 'email', 'pay_method', 'pay_asset', 'pay_amount', 'total', 'samples'];
  const lines = [head.join(',')].concat(rows.map((o) => [o.order_no, o.created_at, o.status, o.email, o.pay_method, o.pay_asset, o.pay_amount, dollars(o.total_cents), o.samples || ''].map(csvCell).join(',')));
  log(req, 'orders.export', 'order', '', `${rows.length} rows${f.status ? `, status ${f.status}` : ''}${f.q ? ', filtered by search' : ''}`);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="orders-${today()}.csv"`);
  res.send(lines.join('\r\n') + '\r\n');
});

const orderByNo = (no) => get('SELECT * FROM orders WHERE order_no = ?', orders.normalizeOrderNo(no));
const activeCertOf = (sampleId) => get("SELECT public_id FROM certificates WHERE sample_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1", sampleId);
// A certificate can be written while the sample is in the laboratory, or to replace a revoked one.
const canCertify = (order, sampleId) => !activeCertOf(sampleId) && (LAB_STATUSES.includes(order.status) || order.status === 'certificate_issued');
const allCertified = (orderId) => get(`SELECT COUNT(*) AS n FROM order_samples s WHERE s.order_id = ? AND NOT EXISTS (SELECT 1 FROM certificates c WHERE c.sample_id = s.id AND c.status = 'active')`, orderId).n === 0;

router.get('/orders/:no', (req, res) => {
  const order = orderByNo(req.params.no);
  if (!order) return notFound(res, 'That order');
  if (order.order_no !== req.params.no) return res.redirect(`/admin/orders/${order.order_no}`);
  const samples = orders.samplesOf(order.id).map((s) => ({ ...s, canCertify: canCertify(order, s.id) }));
  res.render('admin/order', {
    title: `Order ${order.order_no}`, order, samples,
    events: orders.eventsOf(order.id),
    moves: orders.allowed(order.status).filter((s) => s !== 'paid' || order.status !== 'awaiting_payment'),
    canPay: order.status === 'awaiting_payment',
    certified: allCertified(order.id),
    emails: all('SELECT id, kind, to_addr, subject, status, error, created_at FROM emails WHERE order_id = ? ORDER BY id DESC', order.id),
    kinds: mail.ORDER_EMAIL_KINDS,
    placeholders: setting('wallets_are_placeholders') === '1',
    inLab: LAB_STATUSES.includes(order.status),
  });
});

router.post('/orders/:no/status', async (req, res, next) => {
  try {
    const order = orderByNo(req.params.no);
    if (!order) return notFound(res, 'That order');
    const back = `/admin/orders/${order.order_no}`;
    const status = String(req.body.status || '');
    if (!orders.allowed(order.status).includes(status)) {
      req.flash('err', `This order is "${orders.LABELS[order.status]}" and cannot be moved to "${orders.LABELS[status] || status}".`);
      return res.redirect(back);
    }
    if (status === 'certificate_issued' && !allCertified(order.id)) {
      req.flash('err', 'Not every sample has an active certificate yet. Issue the missing certificates; the order then completes by itself.');
      return res.redirect(back);
    }
    const notify = req.body.notify === '1';
    await orders.setStatus(order.id, status, {
      actor: req.admin.email, ip: req.ip, note: clean(req.body.note, 300), notify,
      reference: clean(req.body.reference, 120) || undefined, carrier: clean(req.body.carrier, 40), tracking: clean(req.body.tracking, 60),
    });
    req.flash('ok', `Order moved to "${orders.LABELS[status]}".${notify && order.email ? ' The customer was notified.' : ''}`);
    res.redirect(back);
  } catch (e) { next(e); }
});

router.post('/orders/:no/tracking', (req, res) => {
  const order = orderByNo(req.params.no);
  if (!order) return notFound(res, 'That order');
  const carrier = clean(req.body.carrier, 40), tracking = clean(req.body.tracking, 60);
  run('UPDATE orders SET inbound_carrier = ?, inbound_tracking = ?, updated_at = ? WHERE id = ?', carrier, tracking, now(), order.id);
  log(req, 'order.tracking', 'order', order.order_no, [carrier, tracking].filter(Boolean).join(' ') || 'cleared');
  req.flash('ok', 'Inbound shipment details saved.');
  res.redirect(`/admin/orders/${order.order_no}`);
});

router.post('/orders/:no/note', (req, res) => {
  const order = orderByNo(req.params.no);
  if (!order) return notFound(res, 'That order');
  run('UPDATE orders SET admin_note = ? WHERE id = ?', text(req.body.admin_note, 2000), order.id);
  log(req, 'order.note', 'order', order.order_no, 'Internal note updated');
  req.flash('ok', 'Note saved.');
  res.redirect(`/admin/orders/${order.order_no}`);
});

router.post('/orders/:no/email', async (req, res, next) => {
  try {
    const order = orderByNo(req.params.no);
    if (!order) return notFound(res, 'That order');
    const kind = String(req.body.kind || '');
    const back = `/admin/orders/${order.order_no}`;
    if (!mail.ORDER_EMAIL_KINDS.includes(kind)) { req.flash('err', 'Choose which message to send.'); return res.redirect(back); }
    if (!order.email) { req.flash('err', 'This order has no email address, so nothing can be sent.'); return res.redirect(back); }
    const r = await mail.sendOrderEmail(order.id, kind);
    log(req, 'order.email_sent', 'order', order.order_no, `${kind}: ${r ? r.status : 'not sent'}`);
    flashMail(req, r);
    res.redirect(back);
  } catch (e) { next(e); }
});

function flashMail(req, r) {
  if (!r) req.flash('err', 'The message could not be created.');
  else if (r.status === 'sent') req.flash('ok', 'Message sent.');
  else if (r.status === 'stored') req.flash('warn', 'SMTP is not configured: the message was stored in the outbox but not delivered.');
  else req.flash('err', `Delivery failed: ${r.error || 'unknown error'}. The message is in the outbox.`);
}

// ---- tests, categories, add-ons -------------------------------------------------------------
const KINDS = ['substance', 'blend', 'blind'];
// Returns a free slug. A slug typed by hand is never altered silently: a clash is reported instead.
function freeSlug(table, wanted, selfId, auto) {
  const taken = (s) => !!get(`SELECT 1 AS x FROM ${table} WHERE slug = ? AND id != ?`, s, selfId || 0);
  if (!wanted) return null;
  if (!taken(wanted)) return wanted;
  if (!auto) return null;
  for (let i = 2; i < 1000; i++) if (!taken(`${wanted}-${i}`)) return `${wanted}-${i}`;
  return null;
}
function slugFor(table, body, name, selfId, errors) {
  const typed = util.slugify(clean(body.slug, 120));
  const slug = freeSlug(table, typed || util.slugify(name), selfId, !typed);
  if (!slug && name) errors.push(typed ? `The slug "${typed}" is already in use. Choose another one or leave the field empty.` : 'A slug could not be derived from the name. Enter one by hand.');
  return slug || typed;
}

function readTest(body, selfId) {
  const errors = [];
  const t = {
    name: clean(body.name, 120), category_id: int(body.category_id, 0) || null, kind: KINDS.includes(body.kind) ? body.kind : 'substance',
    cas: clean(body.cas, 60), formula: clean(body.formula, 120), aka: clean(body.aka, 300), summary: clean(body.summary, 400),
    description: text(body.description, 6000), method: text(body.method, 1000), detection_limit: text(body.detection_limit, 1000), sample_requirement: text(body.sample_requirement, 1000),
    turnaround_days: int(body.turnaround_days, 0), active: body.active === '1' ? 1 : 0, sort: int(body.sort, 0),
    price: clean(body.price, 20), mol_weight: clean(body.mol_weight, 20).replace(',', '.'),
  };
  if (!t.name) errors.push('Enter a name.');
  t.slug = slugFor('tests', body, t.name, selfId, errors);
  t.price_cents = parseDollars(t.price);
  if (t.price_cents === null) errors.push('Enter the price in dollars, for example 175 or 175.00.');
  t.mw = null;
  if (t.mol_weight !== '') {
    t.mw = Number(t.mol_weight);
    if (!Number.isFinite(t.mw) || t.mw <= 0) errors.push('The molecular weight must be a positive number, or empty.');
  }
  if (t.turnaround_days < 1 || t.turnaround_days > 120) errors.push('Turnaround must be between 1 and 120 days.');
  if (t.category_id && !get('SELECT 1 AS x FROM categories WHERE id = ?', t.category_id)) errors.push('That category no longer exists.');
  return { t, errors };
}
const testFormView = (res, status, test, errors, isNew) => res.status(status).render('admin/test_form', {
  title: isNew ? 'New test' : `Edit ${test.name || 'test'}`, test, errors, isNew,
  categories: all('SELECT id, name FROM categories ORDER BY sort, id'), kinds: KINDS,
  refs: isNew ? null : { samples: get('SELECT COUNT(*) AS n FROM order_samples WHERE test_id = ?', test.id).n, open: get(`SELECT COUNT(*) AS n FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE s.test_id = ? AND o.${OPEN_SQL}`, test.id).n },
});

router.get('/tests', (req, res) => {
  const q = clean(req.query.q, 80);
  const category = req.query.category === 'none' ? 'none' : int(req.query.category, 0);
  const state = ['active', 'inactive'].includes(req.query.state) ? req.query.state : '';
  const kind = KINDS.includes(req.query.kind) ? req.query.kind : '';
  let where = '1 = 1';
  const params = [];
  if (q) { where += " AND (t.name LIKE ? ESCAPE '\\' OR t.cas LIKE ? ESCAPE '\\' OR t.aka LIKE ? ESCAPE '\\' OR t.slug LIKE ? ESCAPE '\\')"; const l = likeTerm(q); params.push(l, l, l, l); }
  if (category === 'none') where += ' AND t.category_id IS NULL';
  else if (category) { where += ' AND t.category_id = ?'; params.push(category); }
  if (state) where += ` AND t.active = ${state === 'active' ? 1 : 0}`;
  if (kind) { where += ' AND t.kind = ?'; params.push(kind); }
  const { p, per, offset } = pageOf(req, 100);
  const total = get(`SELECT COUNT(*) AS n FROM tests t WHERE ${where}`, ...params).n;
  const rows = all(`SELECT t.*, c.name AS category_name FROM tests t LEFT JOIN categories c ON c.id = t.category_id WHERE ${where} ORDER BY t.sort, t.id LIMIT ? OFFSET ?`, ...params, per, offset);
  res.render('admin/tests', { title: 'Tests', tab: 'tests', rows, f: { q, category, state, kind }, kinds: KINDS, categories: all('SELECT id, name FROM categories ORDER BY sort, id'), pg: pager(req, total, p, per) });
});
router.get('/tests/new', (req, res) => {
  const sort = (get('SELECT MAX(sort) AS s FROM tests').s ?? -1) + 1;
  testFormView(res, 200, { name: '', slug: '', category_id: int(req.query.category, 0) || null, kind: 'substance', price: '', mol_weight: '', turnaround_days: int(setting('turnaround_target_days'), 5) || 5, active: 1, sort }, [], true);
});
router.post('/tests/new', (req, res, next) => {
  try {
    const { t, errors } = readTest(req.body, 0);
    if (errors.length) return testFormView(res, 422, t, errors, true);
    const info = run(`INSERT INTO tests (slug, name, category_id, kind, cas, formula, mol_weight, aka, summary, description, method, detection_limit, sample_requirement, price_cents, turnaround_days, active, sort, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, t.slug, t.name, t.category_id, t.kind, t.cas, t.formula, t.mw, t.aka, t.summary, t.description, t.method, t.detection_limit, t.sample_requirement, t.price_cents, t.turnaround_days, t.active, t.sort, now());
    log(req, 'test.create', 'test', info.lastInsertRowid, `${t.name} (${t.slug}), ${util.money(t.price_cents)}`);
    req.flash('ok', `Test "${t.name}" created.`);
    res.redirect('/admin/tests');
  } catch (e) { next(e); }
});
router.get('/tests/:id(\\d+)', (req, res) => {
  const test = get('SELECT * FROM tests WHERE id = ?', int(req.params.id));
  if (!test) return notFound(res, 'That test');
  testFormView(res, 200, { ...test, price: dollars(test.price_cents), mol_weight: test.mol_weight ?? '' }, [], false);
});
router.post('/tests/:id(\\d+)', (req, res, next) => {
  try {
    const old = get('SELECT * FROM tests WHERE id = ?', int(req.params.id));
    if (!old) return notFound(res, 'That test');
    const { t, errors } = readTest(req.body, old.id);
    if (errors.length) return testFormView(res, 422, { ...t, id: old.id }, errors, false);
    run(`UPDATE tests SET slug = ?, name = ?, category_id = ?, kind = ?, cas = ?, formula = ?, mol_weight = ?, aka = ?, summary = ?, description = ?, method = ?, detection_limit = ?, sample_requirement = ?, price_cents = ?, turnaround_days = ?, active = ?, sort = ? WHERE id = ?`,
      t.slug, t.name, t.category_id, t.kind, t.cas, t.formula, t.mw, t.aka, t.summary, t.description, t.method, t.detection_limit, t.sample_requirement, t.price_cents, t.turnaround_days, t.active, t.sort, old.id);
    const diff = [];
    if (old.price_cents !== t.price_cents) diff.push(`price ${util.money(old.price_cents)} to ${util.money(t.price_cents)}`);
    if (old.slug !== t.slug) diff.push(`slug ${old.slug} to ${t.slug}`);
    if (old.active !== t.active) diff.push(t.active ? 'activated' : 'deactivated');
    log(req, 'test.update', 'test', old.id, `${t.name}${diff.length ? ': ' + diff.join(', ') : ''}`);
    req.flash('ok', `Test "${t.name}" saved.`);
    res.redirect('/admin/tests');
  } catch (e) { next(e); }
});
router.post('/tests/:id(\\d+)/delete', (req, res) => {
  const test = get('SELECT * FROM tests WHERE id = ?', int(req.params.id));
  if (!test) return notFound(res, 'That test');
  // order_samples keeps its own copy of the name and slug; test_id is a plain reference, so old orders are unaffected.
  run('DELETE FROM tests WHERE id = ?', test.id);
  log(req, 'test.delete', 'test', test.id, `${test.name} (${test.slug})`);
  req.flash('ok', `Test "${test.name}" deleted. Existing orders keep their own copy of the name.`);
  res.redirect('/admin/tests');
});

// categories
function readCategory(body, selfId) {
  const errors = [];
  const c = { name: clean(body.name, 80), blurb: clean(body.blurb, 300), sort: int(body.sort, 0) };
  if (!c.name) errors.push('Enter a name.');
  c.slug = slugFor('categories', body, c.name, selfId, errors);
  return { c, errors };
}
const categoriesView = (res, status, extra = {}) => res.status(status).render('admin/categories', {
  title: 'Categories', tab: 'categories', errors: [], edit: null,
  rows: all('SELECT c.*, (SELECT COUNT(*) FROM tests WHERE category_id = c.id) AS n_tests FROM categories c ORDER BY c.sort, c.id'),
  form: { name: '', slug: '', blurb: '', sort: (get('SELECT MAX(sort) AS s FROM categories').s ?? -1) + 1 }, ...extra,
});
router.get('/tests/categories', (req, res) => categoriesView(res, 200));
router.post('/tests/categories', (req, res, next) => {
  try {
    const { c, errors } = readCategory(req.body, 0);
    if (errors.length) return categoriesView(res, 422, { errors, form: c });
    const info = run('INSERT INTO categories (slug, name, blurb, sort) VALUES (?,?,?,?)', c.slug, c.name, c.blurb, c.sort);
    log(req, 'category.create', 'category', info.lastInsertRowid, `${c.name} (${c.slug})`);
    req.flash('ok', `Category "${c.name}" created.`);
    res.redirect('/admin/tests/categories');
  } catch (e) { next(e); }
});
router.get('/tests/categories/:id(\\d+)', (req, res) => {
  const cat = get('SELECT * FROM categories WHERE id = ?', int(req.params.id));
  if (!cat) return notFound(res, 'That category');
  categoriesView(res, 200, { edit: cat, form: cat, title: `Edit ${cat.name}` });
});
router.post('/tests/categories/:id(\\d+)', (req, res, next) => {
  try {
    const cat = get('SELECT * FROM categories WHERE id = ?', int(req.params.id));
    if (!cat) return notFound(res, 'That category');
    const { c, errors } = readCategory(req.body, cat.id);
    if (errors.length) return categoriesView(res, 422, { errors, edit: cat, form: c });
    run('UPDATE categories SET slug = ?, name = ?, blurb = ?, sort = ? WHERE id = ?', c.slug, c.name, c.blurb, c.sort, cat.id);
    log(req, 'category.update', 'category', cat.id, `${c.name} (${c.slug})`);
    req.flash('ok', `Category "${c.name}" saved.`);
    res.redirect('/admin/tests/categories');
  } catch (e) { next(e); }
});
router.post('/tests/categories/:id(\\d+)/delete', (req, res) => {
  const cat = get('SELECT * FROM categories WHERE id = ?', int(req.params.id));
  if (!cat) return notFound(res, 'That category');
  const n = get('SELECT COUNT(*) AS n FROM tests WHERE category_id = ?', cat.id).n;
  run('DELETE FROM categories WHERE id = ?', cat.id);            // tests.category_id is set to NULL by the foreign key
  log(req, 'category.delete', 'category', cat.id, `${cat.name} (${cat.slug}), ${n} tests left without a category`);
  req.flash('ok', `Category "${cat.name}" deleted.${n ? ` ${n} test${n === 1 ? ' is' : 's are'} now without a category.` : ''}`);
  res.redirect('/admin/tests/categories');
});

// add-ons
function readAddon(body, selfId) {
  const errors = [];
  const a = { name: clean(body.name, 120), description: text(body.description, 600), price: clean(body.price, 20), active: body.active === '1' ? 1 : 0, sort: int(body.sort, 0) };
  if (!a.name) errors.push('Enter a name.');
  a.slug = slugFor('addons', body, a.name, selfId, errors);
  a.price_cents = parseDollars(a.price);
  if (a.price_cents === null) errors.push('Enter the price in dollars, for example 90 or 90.00.');
  return { a, errors };
}
const addonsView = (res, status, extra = {}) => res.status(status).render('admin/addons', {
  title: 'Add-ons', tab: 'addons', errors: [], edit: null,
  rows: all('SELECT * FROM addons ORDER BY sort, id'),
  form: { name: '', slug: '', description: '', price: '', active: 1, sort: (get('SELECT MAX(sort) AS s FROM addons').s ?? -1) + 1 }, ...extra,
});
router.get('/tests/addons', (req, res) => addonsView(res, 200));
router.post('/tests/addons', (req, res, next) => {
  try {
    const { a, errors } = readAddon(req.body, 0);
    if (errors.length) return addonsView(res, 422, { errors, form: a });
    const info = run('INSERT INTO addons (slug, name, description, price_cents, active, sort) VALUES (?,?,?,?,?,?)', a.slug, a.name, a.description, a.price_cents, a.active, a.sort);
    log(req, 'addon.create', 'addon', info.lastInsertRowid, `${a.name} (${a.slug}), ${util.money(a.price_cents)}`);
    req.flash('ok', `Add-on "${a.name}" created.`);
    res.redirect('/admin/tests/addons');
  } catch (e) { next(e); }
});
router.get('/tests/addons/:id(\\d+)', (req, res) => {
  const addon = get('SELECT * FROM addons WHERE id = ?', int(req.params.id));
  if (!addon) return notFound(res, 'That add-on');
  addonsView(res, 200, { edit: addon, form: { ...addon, price: dollars(addon.price_cents) }, title: `Edit ${addon.name}` });
});
router.post('/tests/addons/:id(\\d+)', (req, res, next) => {
  try {
    const addon = get('SELECT * FROM addons WHERE id = ?', int(req.params.id));
    if (!addon) return notFound(res, 'That add-on');
    const { a, errors } = readAddon(req.body, addon.id);
    if (errors.length) return addonsView(res, 422, { errors, edit: addon, form: a });
    run('UPDATE addons SET slug = ?, name = ?, description = ?, price_cents = ?, active = ?, sort = ? WHERE id = ?', a.slug, a.name, a.description, a.price_cents, a.active, a.sort, addon.id);
    log(req, 'addon.update', 'addon', addon.id, `${a.name} (${a.slug}), ${util.money(a.price_cents)}${addon.active !== a.active ? (a.active ? ', activated' : ', deactivated') : ''}`);
    req.flash('ok', `Add-on "${a.name}" saved.`);
    res.redirect('/admin/tests/addons');
  } catch (e) { next(e); }
});
router.post('/tests/addons/:id(\\d+)/delete', (req, res) => {
  const addon = get('SELECT * FROM addons WHERE id = ?', int(req.params.id));
  if (!addon) return notFound(res, 'That add-on');
  run('DELETE FROM addons WHERE id = ?', addon.id);
  log(req, 'addon.delete', 'addon', addon.id, `${addon.name} (${addon.slug})`);
  req.flash('ok', `Add-on "${addon.name}" deleted. Existing orders keep their own copy.`);
  res.redirect('/admin/tests/addons');
});

// ---- certificates: form model -------------------------------------------------------------
const REPORT_DIR = path.join(config.DATA_DIR, 'uploads', 'lab-reports');
const REPORT_NAME = /^[a-f0-9]{32}\.pdf$/;
const MAX_TRACE_POINTS = 5000;
const HPLC_DEFAULTS = certs.normaliseResults({}, {}).hplc;
const STANDARD_CONTAMINANTS = [
  'Trifluoroacetate (TFA) | Not detected | Counter-ion from purification | no',
  'tert-Butyl adducts (tBu) | Not detected | Synthesis protecting-group residual | no',
  'Fentanyl and analogues | Not detected | Adulterant screen | yes',
].join('\n');
const FORM_FIELDS = ['hplc_purity_pct', 'ms_purity_pct', 'content_mg', 'ms_expected', 'ms_observed', 'ms_result', 'ms_ions', 'endotoxin_eu_mg', 'appearance', 'notes',
  'hplc_column', 'hplc_mobile_a', 'hplc_mobile_b', 'hplc_gradient', 'hplc_flow', 'hplc_wavelength', 'hplc_run_min', 'peaks', 'impurities', 'contaminants', 'trace', 'verdict', 'seed', 'ms_method', 'endotoxin_method'];

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 2, fields: 80, fieldSize: 2 * 1024 * 1024 } });
// Multer runs after the session and CSRF checks (the token travels in the query string for multipart forms).
const withUpload = (mw) => (req, res, next) => mw(req, res, (err) => {
  if (!err) return next();
  const big = err.code === 'LIMIT_FILE_SIZE' || err.code === 'LIMIT_FIELD_VALUE';
  const why = err.code === 'LIMIT_FILE_SIZE' ? 'The file is larger than 10 MB.' : err.code === 'LIMIT_FIELD_VALUE' ? 'The pasted text is too large. Upload the instrument trace as a file instead.' : 'The upload could not be read.';
  fail(res, big ? 413 : 400, 'Upload rejected', `${why} Use the back button of the browser: your entries are still in the form.`);
});
const certUpload = withUpload(upload.fields([{ name: 'trace_file', maxCount: 1 }, { name: 'report_pdf', maxCount: 1 }]));

function removeReportFile(name) {
  if (!REPORT_NAME.test(String(name))) return;
  try { fs.unlinkSync(path.join(REPORT_DIR, name)); } catch { /* already gone */ }
}
// Stores an uploaded instrument report under a random name. PDF only.
function storeReport(file) {
  if (!file) return {};
  const looksPdf = file.buffer.length > 8 && file.buffer.subarray(0, 5).toString('latin1') === '%PDF-';
  if (!looksPdf || !(file.mimetype === 'application/pdf' || /\.pdf$/i.test(file.originalname || ''))) return { error: 'The instrument report must be a PDF file.' };
  // Reports uploaded for a preview that was never issued are cleared after a day.
  try {
    for (const f of fs.readdirSync(REPORT_DIR)) {
      if (!REPORT_NAME.test(f)) continue;
      const full = path.join(REPORT_DIR, f);
      if (Date.now() - fs.statSync(full).mtimeMs > 86400000 && !get('SELECT 1 AS x FROM certificates WHERE lab_report_file = ?', f)) fs.unlinkSync(full);
    }
  } catch { /* housekeeping only */ }
  const name = `${crypto.randomBytes(16).toString('hex')}.pdf`;
  fs.writeFileSync(path.join(REPORT_DIR, name), file.buffer, { mode: 0o600 });
  return { name };
}
// A detached or replaced report is deleted once no certificate points at it any more.
function dropReportIfUnused(name) {
  if (name && !get('SELECT 1 AS x FROM certificates WHERE lab_report_file = ?', name)) removeReportFile(name);
}
const reportExists = (name) => REPORT_NAME.test(String(name)) && fs.existsSync(path.join(REPORT_DIR, name));

const str = (v) => (v === null || v === undefined ? '' : String(v));
function blankForm(facts) {
  return {
    hplc_purity_pct: '', ms_purity_pct: '', content_mg: '', ms_expected: facts && facts.mol_weight ? String(facts.mol_weight) : '', ms_observed: '', ms_result: '', ms_ions: '',
    endotoxin_eu_mg: '', endotoxin_below_loq: false, appearance: '', notes: '',
    hplc_column: HPLC_DEFAULTS.column, hplc_mobile_a: HPLC_DEFAULTS.mobile_a, hplc_mobile_b: HPLC_DEFAULTS.mobile_b, hplc_gradient: HPLC_DEFAULTS.gradient,
    hplc_flow: String(HPLC_DEFAULTS.flow_ml_min), hplc_wavelength: String(HPLC_DEFAULTS.wavelength_nm), hplc_run_min: String(HPLC_DEFAULTS.run_min),
    peaks: '', impurities: '', contaminants: STANDARD_CONTAMINANTS, trace: '', verdict: '', seed: '', ms_method: '', endotoxin_method: '',
  };
}
// The structured input, written back as the text the form shows.
function formFromInput(i) {
  const b = blankForm(null);
  return {
    hplc_purity_pct: str(i.hplc_purity_pct), ms_purity_pct: str(i.ms_purity_pct), content_mg: str(i.content_mg),
    ms_expected: str(i.ms_expected), ms_observed: str(i.ms_observed), ms_result: ['Confirmed', 'Not confirmed'].includes(i.ms_result) ? i.ms_result : '',
    ms_ions: (i.ms_ions || []).map((x) => `${x.label}, ${x.mz}`).join('\n'),
    endotoxin_eu_mg: str(i.endotoxin_eu_mg), endotoxin_below_loq: !!i.endotoxin_below_loq, appearance: str(i.appearance), notes: str(i.notes),
    hplc_column: str(i.hplc_column) || b.hplc_column, hplc_mobile_a: str(i.hplc_mobile_a) || b.hplc_mobile_a, hplc_mobile_b: str(i.hplc_mobile_b) || b.hplc_mobile_b, hplc_gradient: str(i.hplc_gradient) || b.hplc_gradient,
    hplc_flow: str(i.hplc_flow) || b.hplc_flow, hplc_wavelength: str(i.hplc_wavelength) || b.hplc_wavelength, hplc_run_min: str(i.hplc_run_min) || b.hplc_run_min,
    peaks: (i.peaks || []).map((p) => [p.rt, p.area_pct].concat(p.name ? [p.name] : []).join(', ')).join('\n'),
    impurities: (i.impurities || []).map((x) => `${x.name}, ${str(x.shift_da)}, ${x.pct}`).join('\n'),
    contaminants: (i.contaminants || []).map((c) => `${c.name} | ${c.result === 'Detected' ? 'Detected' : 'Not detected'} | ${c.note || ''} | ${c.concern ? 'yes' : 'no'}`).join('\n'),
    trace: (i.trace || []).map((p) => `${p[0]},${p[1]}`).join('\n'),
    verdict: ['CONFIRMED', 'NOT CONFIRMED'].includes(i.verdict) ? i.verdict : '',
    seed: str(i.seed), ms_method: str(i.ms_method), endotoxin_method: str(i.endotoxin_method),
  };
}
function formFromBody(b) {
  const f = {};
  for (const k of FORM_FIELDS) f[k] = typeof b[k] === 'string' ? b[k].replace(/\r\n?/g, '\n') : '';
  f.endotoxin_below_loq = b.endotoxin_below_loq === '1';
  return f;
}
// The current revision of a certificate as form input, for a correction.
function inputFromRevision(d) {
  const R = d.results, H = d.hplc;
  const autoMs = certs.normaliseResults({ ms_expected: R.ms.expected_da, ms_observed: R.ms.observed_da }, d.sample).results.ms.result;
  return {
    appearance: R.appearance, hplc_purity_pct: R.hplc_purity_pct, ms_purity_pct: R.ms_purity_pct, content_mg: R.content_mg,
    ms_expected: R.ms.expected_da, ms_observed: R.ms.observed_da, ms_result: R.ms.result === autoMs ? '' : R.ms.result, ms_ions: R.ms.ions || [], ms_method: R.ms.method,
    endotoxin_eu_mg: R.endotoxin.value_eu_mg, endotoxin_below_loq: R.endotoxin.below_loq, endotoxin_method: R.endotoxin.method,
    impurities: R.impurities || [], contaminants: R.contaminants || [], notes: R.notes, peaks: H.peaks || [], trace: H.trace || [],
    hplc_column: H.column, hplc_mobile_a: H.mobile_a, hplc_mobile_b: H.mobile_b, hplc_gradient: H.gradient, hplc_flow: H.flow_ml_min, hplc_wavelength: H.wavelength_nm, hplc_run_min: H.run_min,
    seed: H.seed, verdict: d.verdict === certs.verdictFor(R).verdict ? '' : d.verdict,
  };
}

const lines = (s) => String(s || '').split('\n').map((l) => l.trim()).filter(Boolean);
// "a, b, c" with decimal points, or "a; b; c" / tab separated where a decimal comma is allowed.
function cells(line) {
  if (/[;\t]/.test(line)) return line.split(/[;\t]/).map((c) => c.trim());
  return line.split(',').map((c) => c.trim());
}
const toNum = (s) => { const v = String(s ?? '').trim().replace(',', '.'); return v !== '' && Number.isFinite(Number(v)) ? Number(v) : null; };

// Parses an exported trace: one "minutes,mAU" pair per line. Header lines are skipped.
function parseTrace(raw, errors) {
  const pts = [];
  let bad = 0;
  for (const line of String(raw || '').split(/\r?\n|\r/)) {
    const l = line.trim();
    if (!l) continue;
    const parts = /[;\t]/.test(l) ? l.split(/[;\t]/) : l.includes(',') ? l.split(',') : l.split(/\s+/);
    const t = toNum(parts[0]), v = toNum(parts[1]);
    if (parts.length < 2 || t === null || v === null) { bad++; continue; }
    if (t < 0 || Math.abs(v) > 1e7) { bad++; continue; }
    pts.push([t, v]);
  }
  if (!pts.length && bad === 0) return [];
  if (bad > 3) { errors.push(`The instrument trace has ${bad} lines that are not "minutes,mAU". Only header lines may differ.`); return []; }
  if (pts.length < 20) { errors.push('The instrument trace needs at least 20 data points (one "minutes,mAU" pair per line).'); return []; }
  pts.sort((a, b) => a[0] - b[0]);
  const last = pts[pts.length - 1][0];
  if (last <= 0 || last > 240) { errors.push('The instrument trace must cover between 0 and 240 minutes.'); return []; }
  if (Math.max(...pts.map((p) => p[1])) < 1) { errors.push('The instrument trace contains no signal above 1 mAU. Check the units of the export.'); return []; }
  if (pts.length <= MAX_TRACE_POINTS) return pts;
  // Longer exports are reduced to the lowest and highest reading of each interval, so peak heights are kept.
  const out = [];
  const size = Math.ceil(pts.length / (MAX_TRACE_POINTS / 2));
  for (let i = 0; i < pts.length; i += size) {
    const chunk = pts.slice(i, i + size);
    let lo = chunk[0], hi = chunk[0];
    for (const p of chunk) { if (p[1] < lo[1]) lo = p; if (p[1] > hi[1]) hi = p; }
    if (lo === hi) out.push(lo); else out.push(...(lo[0] <= hi[0] ? [lo, hi] : [hi, lo]));
  }
  return out;
}

// Turns the form text into the input object certs.normaliseResults expects. Nothing is guessed: a line that cannot be read is an error.
function inputFromForm(f, traceFileText) {
  const errors = [], warnings = [];
  const number = (key, label, { min = 0, max = Infinity } = {}) => {
    const raw = String(f[key] ?? '').trim();
    if (raw === '') return null;
    const n = toNum(raw);
    if (n === null) { errors.push(`${label} must be a number.`); return null; }
    if (n < min || n > max) { errors.push(`${label} must be between ${min} and ${max}.`); return null; }
    return n;
  };
  const input = {
    appearance: clean(f.appearance, 200), notes: text(f.notes, 1000),
    hplc_purity_pct: number('hplc_purity_pct', 'HPLC purity', { max: 100 }),
    ms_purity_pct: number('ms_purity_pct', 'MS purity', { max: 100 }),
    content_mg: number('content_mg', 'Content', { max: 1e6 }),
    ms_expected: number('ms_expected', 'Expected mass', { max: 1e6 }),
    ms_observed: number('ms_observed', 'Observed mass', { max: 1e6 }),
    ms_result: ['Confirmed', 'Not confirmed'].includes(f.ms_result) ? f.ms_result : '',
    endotoxin_eu_mg: number('endotoxin_eu_mg', 'Endotoxin', { max: 1e6 }),
    endotoxin_below_loq: !!f.endotoxin_below_loq,
    hplc_column: clean(f.hplc_column, 120), hplc_mobile_a: clean(f.hplc_mobile_a, 120), hplc_mobile_b: clean(f.hplc_mobile_b, 120), hplc_gradient: clean(f.hplc_gradient, 120),
    hplc_flow: number('hplc_flow', 'Flow rate', { min: 0.01, max: 50 }),
    hplc_wavelength: number('hplc_wavelength', 'Wavelength', { min: 100, max: 900 }),
    hplc_run_min: number('hplc_run_min', 'Run time', { min: 1, max: 240 }),
    verdict: ['CONFIRMED', 'NOT CONFIRMED'].includes(f.verdict) ? f.verdict : '',
    ms_ions: [], peaks: [], impurities: [], contaminants: [], trace: [],
  };
  if (input.endotoxin_below_loq && input.endotoxin_eu_mg === null) errors.push('"Below LOQ" is ticked: enter the limit of quantitation as the endotoxin value, or untick it.');
  if (clean(f.ms_method, 120)) input.ms_method = clean(f.ms_method, 120);
  if (clean(f.endotoxin_method, 120)) input.endotoxin_method = clean(f.endotoxin_method, 120);
  if (toNum(f.seed) !== null) input.seed = toNum(f.seed);

  lines(f.ms_ions).forEach((l, n) => {
    const m = /^(.*?)[\s,;]+(\d+(?:[.,]\d+)?)$/.exec(l);
    if (!m || !m[1].trim()) return errors.push(`Observed ions, line ${n + 1}: write "label, m/z", for example "[M+2H]2+, 1234.56".`);
    input.ms_ions.push({ label: m[1].trim().replace(/[,;]+$/, '').slice(0, 30), mz: toNum(m[2]) });
  });
  lines(f.peaks).forEach((l, n) => {
    const c = cells(l);
    const rt = toNum(c[0]), area = toNum(c[1]);
    if (c.length < 2 || rt === null || area === null || rt <= 0 || area <= 0 || area > 100) return errors.push(`Peak table, line ${n + 1}: write "retention time, area %, assignment" with a positive time and an area between 0 and 100.`);
    input.peaks.push({ rt, area_pct: area, name: c.slice(2).join(', ').slice(0, 80) });
  });
  lines(f.impurities).forEach((l, n) => {
    const c = cells(l);
    const pct = toNum(c[c.length - 1]);
    const shift = c.length >= 3 ? toNum(c[c.length - 2]) : null;
    const name = c.slice(0, c.length >= 3 ? -2 : -1).join(', ').slice(0, 80);
    if (c.length < 2 || !name || pct === null || pct < 0 || pct > 100 || (c.length >= 3 && c[c.length - 2] !== '' && shift === null)) return errors.push(`Impurities, line ${n + 1}: write "name, mass shift Da, %". The mass shift may be left out.`);
    input.impurities.push({ name, shift_da: shift, pct });
  });
  lines(f.contaminants).forEach((l, n) => {
    const c = l.split('|').map((x) => x.trim());
    const result = /^detected$/i.test(c[1] || '') ? 'Detected' : /^(not detected|nd|none)$/i.test(c[1] || '') ? 'Not detected' : null;
    const flag = (c.length > 3 ? c[c.length - 1] : '').toLowerCase();
    if (!c[0] || !result || (flag && !/^(yes|no|y|n|true|false|1|0)$/.test(flag))) return errors.push(`Contaminants, line ${n + 1}: write "name | Detected or Not detected | note | yes or no".`);
    input.contaminants.push({ name: c[0].slice(0, 80), result, note: (c.length > 3 ? c.slice(2, -1) : c.slice(2)).join(' / ').slice(0, 160), concern: /^(yes|y|true|1)$/.test(flag) });
  });

  input.trace = parseTrace(traceFileText !== undefined && traceFileText !== null ? traceFileText : f.trace, errors);
  if (input.trace.length) {
    const end = Math.ceil(input.trace[input.trace.length - 1][0]);
    if (input.hplc_run_min === null || input.hplc_run_min < end) {
      if (input.hplc_run_min !== null) warnings.push(`The run time was raised to ${end} min so that the whole instrument trace is shown.`);
      input.hplc_run_min = end;
    }
  }
  const run = input.hplc_run_min ?? HPLC_DEFAULTS.run_min;
  if (input.peaks.some((p) => p.rt >= run)) errors.push(`A peak lies outside the run time of ${run} min. Correct the retention time or the run time.`);
  const areaSum = input.peaks.reduce((s, p) => s + p.area_pct, 0);
  if (areaSum > 100.5) errors.push(`The peak areas add up to ${areaSum.toFixed(2)} %, which is more than 100 %.`);
  if (input.hplc_purity_pct === null && !input.peaks.length) errors.push('Enter the HPLC purity or at least the main peak of the peak table.');
  return { input, errors, warnings };
}

function chartFor(hplc) {
  const trace = buildTrace(hplc);
  const W = 920, H = 320;
  const L = layout(trace, W, H, { l: 54, r: 16, t: 20, b: 36 });
  return {
    w: W, h: H, pad: L.pad, path: svgPath(trace, L), source: hplc.trace_source,
    xTicks: L.xTicks.map((t) => ({ t, x: L.x(t) })), yTicks: L.yTicks.map((v) => ({ v, y: L.y(v) })),
    peaks: trace.peaks.map((p) => ({ ...p, x: L.x(p.rt) })),
  };
}

// ---- certificates: what is being written (an order sample, a sample record, or a correction) ----
const validDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const truthy = (v) => v === true || v === '1' || v === 1;
function readCtx(b) {
  return {
    mode: ['order', 'record', 'revise'].includes(b.mode) ? b.mode : '',
    sample_id: int(b.sample_id, 0), test_id: int(b.test_id, 0), public_id: clean(b.public_id, 40).toUpperCase(), sample_code: clean(b.sample_code, 40),
    substance: clean(b.substance, 120), declared_amount: clean(b.declared_amount, 40), lot: clean(b.lot, 60), manufacturer: clean(b.manufacturer, 80),
    received_on: clean(b.received_on, 10), analysed_on: clean(b.analysed_on, 10),
    is_public: truthy(b.is_public), generated: truthy(b.generated), change_note: clean(b.change_note, 300),
    report_file: REPORT_NAME.test(String(b.report_file || '')) ? String(b.report_file) : '',
  };
}
// Loads the records the context points at. `fatal` means the form cannot be shown at all.
function resolveCtx(c) {
  const out = { c, errors: [], seedStr: '' };
  if (c.mode === 'order') {
    out.sample = get('SELECT * FROM order_samples WHERE id = ?', c.sample_id);
    if (!out.sample) return { fatal: 'That sample does not exist.' };
    out.order = get('SELECT * FROM orders WHERE id = ?', out.sample.order_id);
    const existing = activeCertOf(out.sample.id);
    if (existing) return { fatal: `Sample ${out.sample.sample_code} already has certificate ${existing.public_id}. Revise that certificate instead.`, to: `/admin/certificates/${existing.public_id}` };
    if (!canCertify(out.order, out.sample.id)) return { fatal: `Order ${out.order.order_no} is "${orders.LABELS[out.order.status]}". A certificate can be written once the sample has been received.`, to: `/admin/orders/${out.order.order_no}` };
    out.seedStr = `example:${out.sample.sample_code}`;
    out.back = `/admin/orders/${out.order.order_no}`;
  } else if (c.mode === 'record') {
    out.test = get('SELECT * FROM tests WHERE id = ?', c.test_id);
    if (!out.test) return { fatal: 'Choose a test from the catalog.', to: '/admin/certificates/new-sample' };
    if (!/^SAMPLE-[A-Z0-9]{2,10}$/.test(c.sample_code)) c.sample_code = `SAMPLE-${util.randomChars(4)}`;
    c.generated = true;                                  // a record without an order is always a sample record
    out.seedStr = `example:${c.sample_code}`;
    out.back = '/admin/certificates';
  } else if (c.mode === 'revise') {
    out.loaded = certs.loadCertificate(c.public_id);
    if (!out.loaded) return { fatal: 'That certificate does not exist.' };
    if (out.loaded.cert.status !== 'active') return { fatal: 'A revoked certificate cannot be revised.', to: `/admin/certificates/${c.public_id}` };
    if (!out.loaded.current || !out.loaded.current.data) return { fatal: 'The current revision of this certificate cannot be read.', to: `/admin/certificates/${c.public_id}` };
    out.back = `/admin/certificates/${c.public_id}`;
  } else return { fatal: 'Unknown certificate form.' };

  if (c.received_on && !validDay(c.received_on)) out.errors.push('The date received is not a valid date.');
  if (!validDay(c.analysed_on)) out.errors.push('Enter the date of analysis.');
  else if (c.analysed_on > new Date(Date.now() + 86400000).toISOString().slice(0, 10)) out.errors.push('The date of analysis lies in the future.');
  else if (validDay(c.received_on) && c.received_on > c.analysed_on) out.errors.push('The sample cannot have been analysed before it was received.');
  if (c.mode === 'revise' && !c.change_note) out.errors.push('Describe what was corrected. The note is published with the new revision.');
  if (c.mode === 'record' && !c.declared_amount) out.errors.push('Enter the declared amount, for example 10 mg.');
  const days = { received_on: validDay(c.received_on) ? c.received_on : '', analysed_on: validDay(c.analysed_on) ? c.analysed_on : '' };
  if (c.mode === 'order') {
    out.dates = { substance: c.substance || undefined, received_on: days.received_on || undefined, analysed_on: days.analysed_on || undefined };
    out.facts = certs.sampleFromOrder(out.sample.id, out.dates);
  } else if (c.mode === 'record') {
    const t = out.test;
    out.facts = { substance: c.substance || t.name, test: t.name, cas: t.cas, formula: t.formula, mol_weight: t.mol_weight, declared_amount: c.declared_amount, lot: c.lot, manufacturer: c.manufacturer, sample_code: c.sample_code, order_ref: '', ...days };
  } else {
    const prev = out.loaded.current.data.sample;
    out.dates = { substance: c.substance || prev.substance, ...days };
    out.facts = { ...prev, ...out.dates };
  }
  out.isDemo = c.mode === 'revise' ? !!out.loaded.cert.is_demo : c.mode === 'record' ? true : !!c.generated;
  return out;
}
// Values that came from the example generator are recognised even if the hidden flag was lost on the way.
function looksGenerated(input, facts, seedStr) {
  if (!seedStr) return false;
  const g = certs.sampleInput(facts, seedStr);
  return input.hplc_purity_pct === g.hplc_purity_pct && input.ms_purity_pct === g.ms_purity_pct && input.ms_observed === g.ms_observed && input.endotoxin_eu_mg === g.endotoxin_eu_mg;
}
function certFormView(res, status, ctx, f, errors) {
  const c = ctx.c;
  res.status(status).render('admin/cert_form', {
    title: c.mode === 'revise' ? `Revise ${c.public_id}` : c.mode === 'record' ? 'New sample record' : `Certificate for ${ctx.sample.sample_code}`,
    c, f, errors, facts: ctx.facts, order: ctx.order || null, sample: ctx.sample || null, test: ctx.test || null, cert: ctx.loaded ? ctx.loaded.cert : null,
    rev: ctx.loaded ? ctx.loaded.current.rev : 0, isDemo: ctx.isDemo, back: ctx.back, spec: certs.SPEC,
    hasReport: c.report_file ? reportExists(c.report_file) : false,
  });
}
function bounce(req, res, r) {
  req.flash('err', r.fatal);
  res.redirect(r.to || '/admin/certificates');
}

// Listing values are read with json_extract, so the (possibly large) signed payloads are never parsed here.
function certList(query, per, offset) {
  const q = clean(query.q, 80);
  const type = ['real', 'sample'].includes(query.type) ? query.type : '';
  const status = ['active', 'revoked'].includes(query.status) ? query.status : '';
  let where = '1 = 1';
  const params = [];
  if (type) where += ` AND c.is_demo = ${type === 'sample' ? 1 : 0}`;
  if (status) { where += ' AND c.status = ?'; params.push(status); }
  if (q) {
    where += ` AND (c.public_id LIKE ? ESCAPE '\\' OR o.order_no LIKE ? ESCAPE '\\' OR json_extract(r.payload, '$.sample.substance') LIKE ? ESCAPE '\\'
      OR json_extract(r.payload, '$.sample.sample_code') LIKE ? ESCAPE '\\' OR json_extract(r.payload, '$.sample.order_ref') LIKE ? ESCAPE '\\')`;
    const l = likeTerm(q); params.push(l, l, l, l, l);
  }
  const from = `FROM certificates c
    LEFT JOIN cert_revisions r ON r.certificate_id = c.id AND r.rev = (SELECT MAX(rev) FROM cert_revisions WHERE certificate_id = c.id)
    LEFT JOIN order_samples s ON s.id = c.sample_id LEFT JOIN orders o ON o.id = s.order_id WHERE ${where}`;
  const total = get(`SELECT COUNT(*) AS n ${from}`, ...params).n;
  const rows = all(`SELECT c.public_id, c.status, c.is_demo, c.is_public, c.created_at, r.rev AS revs,
      COALESCE(o.order_no, json_extract(r.payload, '$.sample.order_ref'), '') AS order_no,
      COALESCE(json_extract(r.payload, '$.sample.substance'), '') AS substance, COALESCE(json_extract(r.payload, '$.sample.sample_code'), '') AS sample_code,
      json_extract(r.payload, '$.results.hplc_purity_pct') AS purity, COALESCE(json_extract(r.payload, '$.verdict'), '') AS verdict
    ${from} ORDER BY c.created_at DESC, c.id DESC LIMIT ? OFFSET ?`, ...params, per, offset);
  return { rows, total, f: { q, type, status } };
}

// ---- certificates: routes -----------------------------------------------------------------
router.get('/certificates', (req, res) => {
  const { p, per, offset } = pageOf(req);
  const { rows, total, f } = certList(req.query, per, offset);
  const waiting = all(`SELECT s.id, s.sample_code, s.test_name, s.declared_amount, o.order_no, o.status FROM order_samples s JOIN orders o ON o.id = s.order_id
    WHERE o.status IN ('received','in_analysis','analysis_complete') AND NOT EXISTS (SELECT 1 FROM certificates c WHERE c.sample_id = s.id AND c.status = 'active') ORDER BY o.id, s.id`);
  res.render('admin/certificates', { title: 'Certificates', rows, f, waiting, pg: pager(req, total, p, per), demo: get('SELECT COUNT(*) AS n FROM certificates WHERE is_demo = 1').n });
});

router.get('/certificates/new-sample', (req, res) => {
  res.render('admin/cert_sample_new', { title: 'New sample record', tests: all('SELECT t.id, t.name, t.mol_weight, c.name AS category FROM tests t LEFT JOIN categories c ON c.id = t.category_id ORDER BY c.sort, t.sort, t.id') });
});

router.get('/certificates/new', (req, res, next) => {
  try {
    const sampleId = int(req.query.sample, 0);
    const c = readCtx(sampleId
      ? { mode: 'order', sample_id: sampleId, generated: req.query.example === '1' }
      : { mode: 'record', test_id: req.query.test, declared_amount: req.query.amount, lot: req.query.lot, manufacturer: req.query.manufacturer });
    if (c.mode === 'order') {
      const s = get('SELECT id FROM order_samples WHERE id = ?', sampleId);
      if (s) { const base = certs.sampleFromOrder(sampleId); c.received_on = base.received_on; c.analysed_on = base.analysed_on; c.substance = base.substance; }
    } else { c.analysed_on = today(); c.received_on = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10); c.is_public = true; }
    const ctx = resolveCtx(c);
    if (ctx.fatal) return bounce(req, res, ctx);
    if (c.mode === 'record' && !c.substance) c.substance = ctx.test.name;
    const f = ctx.isDemo ? formFromInput(certs.sampleInput(ctx.facts, ctx.seedStr)) : blankForm(ctx.facts);
    certFormView(res, 200, ctx, f, c.mode === 'record' && !c.declared_amount ? ctx.errors : []);
  } catch (e) { next(e); }
});

router.get('/certificates/:id/revise', (req, res, next) => {
  try {
    const loaded = certs.loadCertificate(String(req.params.id).toUpperCase());
    if (!loaded) return notFound(res, 'That certificate');
    const s = loaded.current && loaded.current.data ? loaded.current.data.sample : {};
    const ctx = resolveCtx(readCtx({ mode: 'revise', public_id: loaded.cert.public_id, substance: s.substance, received_on: s.received_on, analysed_on: s.analysed_on, change_note: 'x' }));
    if (ctx.fatal) return bounce(req, res, ctx);
    ctx.c.change_note = '';
    certFormView(res, 200, ctx, formFromInput(inputFromRevision(loaded.current.data)), []);
  } catch (e) { next(e); }
});

// Step 1: the form is checked and shown back as a preview. Nothing is signed or stored here except an uploaded report file.
router.post('/certificates/preview', certUpload, (req, res, next) => {
  try {
    const c = readCtx(req.body);
    const ctx = resolveCtx(c);
    if (ctx.fatal) return bounce(req, res, ctx);
    const f = formFromBody(req.body);
    const files = req.files || {};
    const traceFile = files.trace_file && files.trace_file[0];
    const { input, errors, warnings } = inputFromForm(f, traceFile ? traceFile.buffer.toString('utf8').slice(0, 4 * 1024 * 1024) : null);
    if (traceFile && input.trace.length) f.trace = formFromInput({ trace: input.trace }).trace;
    const all_errors = ctx.errors.concat(errors);
    const stored = storeReport(files.report_pdf && files.report_pdf[0]);
    if (stored.error) all_errors.push(stored.error);
    if (stored.name) c.report_file = stored.name;
    else if (req.body.remove_report === '1') c.report_file = '';
    if (c.report_file && !reportExists(c.report_file)) c.report_file = '';
    if (all_errors.length) return certFormView(res, 422, ctx, f, all_errors);
    previewView(res, ctx, input, warnings);
  } catch (e) { next(e); }
});

function previewView(res, ctx, input, warnings) {
  const c = ctx.c;
  if (c.mode === 'order' && !ctx.isDemo && looksGenerated(input, ctx.facts, ctx.seedStr)) { c.generated = true; ctx.isDemo = true; }
  const { results, hplc } = certs.normaliseResults(input, ctx.facts);
  const auto = certs.verdictFor(results);
  const verdict = input.verdict || auto.verdict;
  const notes = warnings.slice();
  if (input.verdict && input.verdict !== auto.verdict) notes.push(`The verdict was set by hand to ${input.verdict}. The values alone give ${auto.verdict}${auto.reasons.length ? ` (${auto.reasons.join('; ')})` : ''}.`);
  if (results.ms.observed_da === null) notes.push('No observed mass was entered.');
  if (input.ms_result && results.ms.expected_da !== null && results.ms.observed_da !== null) {
    const within = Math.abs(results.ms.expected_da - results.ms.observed_da) <= certs.SPEC.mass_tolerance_da;
    if (within !== (input.ms_result === 'Confirmed')) notes.push(`The MS result was set by hand to "${input.ms_result}", although the observed mass is ${within ? 'within' : 'outside'} ±${certs.SPEC.mass_tolerance_da} Da of the expected mass.`);
  }
  const main = hplc.peaks.reduce((m, p) => (p.area_pct > (m ? m.area_pct : 0) ? p : m), null);
  if (main && results.hplc_purity_pct !== null && Math.abs(main.area_pct - results.hplc_purity_pct) > 0.05) notes.push(`The HPLC purity (${results.hplc_purity_pct} %) differs from the area of the largest peak (${main.area_pct} %).`);
  if (results.content_mg !== null && results.label_mg && Math.abs(results.content_mg / results.label_mg - 1) * 100 > certs.SPEC.content_tolerance_pct) notes.push(`The content is ${(results.content_mg / results.label_mg * 100).toFixed(1)} % of the declared ${results.label_mg} mg.`);
  if (results.endotoxin.result === 'Fail') notes.push(`Endotoxin is above the reference limit of ${certs.SPEC.endotoxin_max_eu_mg} EU/mg.`);
  res.render('admin/cert_preview', {
    title: 'Check before issuing', c, facts: ctx.facts, order: ctx.order || null, cert: ctx.loaded ? ctx.loaded.cert : null, rev: ctx.loaded ? ctx.loaded.current.rev + 1 : 1,
    isDemo: ctx.isDemo, R: results, hplc, verdict, reasons: verdict === auto.verdict ? auto.reasons : [], notes, spec: certs.SPEC,
    chart: chartFor(hplc), payload: JSON.stringify({ c, input }), hasReport: !!c.report_file,
  });
}

// Reads the hidden JSON a preview page carries and checks it again from scratch.
function fromPayload(req) {
  let p;
  try { p = JSON.parse(String(req.body.payload || '')); } catch { return { fatal: 'The preview data could not be read. Start again from the form.' }; }
  if (!p || typeof p !== 'object' || typeof p.c !== 'object' || typeof p.input !== 'object' || !p.c || !p.input) return { fatal: 'The preview data could not be read. Start again from the form.' };
  const ctx = resolveCtx(readCtx(p.c));
  if (ctx.fatal) return ctx;
  let f;
  try { f = formFromInput(p.input); } catch { return { fatal: 'The preview data could not be read. Start again from the form.' }; }
  if (ctx.c.report_file && !reportExists(ctx.c.report_file)) ctx.c.report_file = '';
  return { ctx, f };
}

router.post('/certificates/edit', (req, res, next) => {
  try {
    const r = fromPayload(req);
    if (r.fatal) return bounce(req, res, r);
    certFormView(res, 200, r.ctx, r.f, []);
  } catch (e) { next(e); }
});

// Step 2: sign and store. Only this route creates a certificate or a revision.
router.post('/certificates/issue', async (req, res, next) => {
  try {
    const r = fromPayload(req);
    if (r.fatal) return bounce(req, res, r);
    const { ctx, f } = r;
    const c = ctx.c;
    const { input, errors } = inputFromForm(f, null);
    const problems = ctx.errors.concat(errors);
    if (problems.length) return certFormView(res, 422, ctx, f, problems);
    // Integrity rule: values from the example generator are only ever issued as a sample record.
    const isDemo = ctx.isDemo || (c.mode === 'order' && looksGenerated(input, ctx.facts, ctx.seedStr));

    if (c.mode === 'revise') {
      const rev = certs.reviseCertificate({ publicId: c.public_id, input, note: c.change_note, dates: ctx.dates });
      if (c.report_file) {
        const previous = ctx.loaded.cert.lab_report_file;
        run('UPDATE certificates SET lab_report_file = ? WHERE public_id = ?', c.report_file, c.public_id);
        if (previous !== c.report_file) dropReportIfUnused(previous);
      }
      log(req, 'certificate.revise', 'certificate', c.public_id, `Revision ${rev}: ${c.change_note}${c.report_file ? ' (instrument report replaced)' : ''}`);
      req.flash('ok', `Revision ${rev} of ${c.public_id} was signed and published.`);
      return res.redirect(`/admin/certificates/${c.public_id}`);
    }
    const id = c.mode === 'order'
      ? certs.issueCertificate({ sampleId: ctx.sample.id, input, isDemo, isPublic: c.is_public, dates: ctx.dates })
      : certs.issueCertificate({ sample: ctx.facts, input, isDemo: true, isPublic: c.is_public });
    if (c.report_file) run('UPDATE certificates SET lab_report_file = ? WHERE public_id = ?', c.report_file, id);
    const issued = certs.loadCertificate(id);
    log(req, 'certificate.issue', 'certificate', id, `${ctx.facts.substance}, ${ctx.facts.sample_code}, ${issued.current.data.verdict}${isDemo ? ', SAMPLE RECORD' : ''}${c.is_public ? ', listed publicly' : ''}`);
    if (c.mode === 'order') await orders.syncCertificateStatus(ctx.order.id, req.admin.email);
    req.flash('ok', isDemo ? `Sample record ${id} issued. It is marked publicly as a sample record, not an analytical result.` : `Certificate ${id} was signed and issued.`);
    res.redirect(`/admin/certificates/${id}`);
  } catch (e) { next(e); }
});

router.get('/certificates/:id', (req, res) => {
  const id = String(req.params.id).toUpperCase();
  const loaded = certs.loadCertificate(id);
  if (!loaded) return notFound(res, 'That certificate');
  const cur = loaded.current;
  const sample = loaded.cert.sample_id ? get('SELECT s.*, o.order_no, o.status AS order_status FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE s.id = ?', loaded.cert.sample_id) : null;
  res.render('admin/cert_detail', {
    title: id, cert: loaded.cert, revisions: loaded.revisions.slice().reverse(), cur, data: cur ? cur.data : null, R: cur && cur.data ? cur.data.results : null,
    chainValid: loaded.chainValid, sample, keyId: certs.keyId,
    chart: cur && cur.data ? chartFor(cur.data.hplc) : null,
    hasReport: !!loaded.cert.lab_report_file && fs.existsSync(path.join(REPORT_DIR, path.basename(loaded.cert.lab_report_file))),
    lookups: get('SELECT COUNT(*) AS n FROM verify_log WHERE public_id = ? AND found = 1', id).n,
  });
});

router.post('/certificates/:id/public', (req, res) => {
  const cert = get('SELECT * FROM certificates WHERE public_id = ?', String(req.params.id).toUpperCase());
  if (!cert) return notFound(res, 'That certificate');
  const flag = req.body.is_public === '1' ? 1 : 0;
  run('UPDATE certificates SET is_public = ? WHERE id = ?', flag, cert.id);
  log(req, flag ? 'certificate.public' : 'certificate.private', 'certificate', cert.public_id, flag ? 'Listed on the public results page' : 'Removed from the public results page');
  req.flash('ok', flag ? 'The certificate is now listed on the public results page.' : 'The certificate is no longer listed. It can still be verified by anyone who has the ID.');
  res.redirect(`/admin/certificates/${cert.public_id}`);
});

router.post('/certificates/:id/revoke', (req, res) => {
  const cert = get('SELECT * FROM certificates WHERE public_id = ?', String(req.params.id).toUpperCase());
  if (!cert) return notFound(res, 'That certificate');
  const back = `/admin/certificates/${cert.public_id}`;
  const reason = clean(req.body.reason, 500);
  if (cert.status !== 'active') { req.flash('err', 'This certificate is already revoked.'); return res.redirect(back); }
  if (reason.length < 5) { req.flash('err', 'Give the reason for the revocation. It is shown publicly on the certificate.'); return res.redirect(back); }
  certs.revokeCertificate(cert.public_id, reason);
  log(req, 'certificate.revoke', 'certificate', cert.public_id, reason);
  req.flash('ok', `Certificate ${cert.public_id} is revoked. The public page now shows the revocation and its reason.`);
  res.redirect(back);
});

router.post('/certificates/:id/report', withUpload(upload.single('report_pdf')), (req, res, next) => {
  try {
    const cert = get('SELECT * FROM certificates WHERE public_id = ?', String(req.params.id).toUpperCase());
    if (!cert) return notFound(res, 'That certificate');
    const back = `/admin/certificates/${cert.public_id}`;
    if (req.query.remove === '1') {
      run("UPDATE certificates SET lab_report_file = '' WHERE id = ?", cert.id);
      dropReportIfUnused(cert.lab_report_file);
      log(req, 'certificate.report_removed', 'certificate', cert.public_id, 'Instrument report detached');
      req.flash('ok', 'The instrument report was detached.');
      return res.redirect(back);
    }
    if (!req.file) { req.flash('err', 'Choose a PDF file first.'); return res.redirect(back); }
    const stored = storeReport(req.file);
    if (stored.error) { req.flash('err', stored.error); return res.redirect(back); }
    run('UPDATE certificates SET lab_report_file = ? WHERE id = ?', stored.name, cert.id);
    dropReportIfUnused(cert.lab_report_file);
    log(req, 'certificate.report_attached', 'certificate', cert.public_id, `Instrument report attached (${Math.round(req.file.size / 1024)} kB)`);
    req.flash('ok', 'The instrument report is attached.');
    res.redirect(back);
  } catch (e) { next(e); }
});

// ---- settings -----------------------------------------------------------------------------
const SECRET_KEYS = ['smtp_pass', 'stripe_secret_key', 'stripe_webhook_secret'];
const WALLET_KEYS = ['btc_address', 'usdt_address', 'usdc_address'];
const SETTING_GROUPS = [
  { id: 'brand', title: 'Brand', fields: [
    { key: 'brand_name', label: 'Brand name', max: 60, required: true },
    { key: 'cert_prefix', label: 'Certificate ID prefix', max: 3, required: true, hint: '1 to 3 letters. Used for certificates issued from now on; existing IDs keep theirs.' },
  ] },
  { id: 'company', title: 'Company', note: 'Shown in the footer, on the legal pages and on every certificate and email.', fields: [
    { key: 'company_name', label: 'Legal name', max: 120 },
    { key: 'company_address', label: 'Registered address', max: 300 },
    { key: 'company_reg', label: 'Registration number', max: 60 },
    { key: 'company_vat', label: 'VAT number', max: 40 },
    { key: 'company_country', label: 'Country', max: 60 },
    { key: 'contact_email', label: 'Contact email', type: 'email', max: 160, hint: 'Receives the contact form and is the reply address of outgoing mail.' },
  ] },
  { id: 'laboratory', title: 'Laboratory', fields: [
    { key: 'lab_address', label: 'Shipping address for samples', type: 'textarea', max: 600, wide: true, hint: 'Shown to customers after payment, one line per row.' },
    { key: 'lab_accreditation', label: 'Accreditation', max: 200, hint: 'Leave empty if the laboratory is not accredited. Do not state one that is not held.' },
    { key: 'turnaround_target_days', label: 'Turnaround target (days)', type: 'number', min: 1, max: 60 },
  ] },
  { id: 'payments', title: 'Payments', fields: [
    { key: 'pay_crypto_enabled', label: 'Accept crypto payments', type: 'bool' },
    { type: 'head', label: 'Bitcoin' },
    { key: 'btc_address', label: 'Bitcoin address', max: 120, mono: true, wallet: true },
    { key: 'btc_usd_rate', label: 'BTC/USD manual rate', max: 20, mono: true, hint: 'Used when the live rate is off or cannot be reached.' },
    { key: 'btc_rate_auto', label: 'Use the live BTC/USD rate', type: 'bool' },
    { type: 'head', label: 'Tether (USDT)' },
    { key: 'usdt_address', label: 'USDT address', max: 120, mono: true, wallet: true },
    { key: 'usdt_network', label: 'USDT network', max: 60 },
    { type: 'head', label: 'USD Coin (USDC)' },
    { key: 'usdc_address', label: 'USDC address', max: 120, mono: true, wallet: true },
    { key: 'usdc_network', label: 'USDC network', max: 60 },
    { type: 'head', label: 'Card (Stripe)' },
    { key: 'pay_card_enabled', label: 'Accept card payments', type: 'bool' },
    { key: 'stripe_publishable_key', label: 'Stripe publishable key', max: 200, mono: true },
    { key: 'stripe_secret_key', label: 'Stripe secret key', type: 'secret', max: 200 },
    { key: 'stripe_webhook_secret', label: 'Stripe webhook secret', type: 'secret', max: 200 },
    { type: 'head', label: 'Bank transfer' },
    { key: 'pay_bank_enabled', label: 'Accept bank transfers', type: 'bool' },
    { key: 'bank_holder', label: 'Account holder', max: 120 },
    { key: 'bank_iban', label: 'IBAN', max: 50, mono: true },
    { key: 'bank_bic', label: 'BIC', max: 20, mono: true },
    { key: 'bank_name', label: 'Bank name', max: 120 },
  ] },
  { id: 'mail', title: 'Mail', note: 'Without an SMTP host every message is stored in the outbox only.', fields: [
    { key: 'smtp_host', label: 'SMTP host', max: 200, mono: true },
    { key: 'smtp_port', label: 'SMTP port', type: 'number', min: 1, max: 65535 },
    { key: 'smtp_user', label: 'SMTP user', max: 200, mono: true },
    { key: 'smtp_pass', label: 'SMTP password', type: 'secret', max: 400 },
    { key: 'smtp_secure', label: 'Implicit TLS (port 465)', type: 'bool' },
    { key: 'mail_from', label: 'From', max: 200, hint: 'For example: Daltonproof <results@example.com>' },
  ] },
];
const SETTING_FIELDS = SETTING_GROUPS.flatMap((g) => g.fields).filter((f) => f.key);
{
  const covered = new Set(SETTING_FIELDS.map((f) => f.key).concat(['wallets_are_placeholders']));
  const missing = Object.keys(DEFAULTS).filter((k) => !covered.has(k));
  if (missing.length) console.warn(`[admin] settings without a form field: ${missing.join(', ')}`);
}

function settingsView(res, status, values, errors) {
  const stored = {};
  for (const k of SECRET_KEYS) stored[k] = setting(k) !== '';
  const env = {};
  for (const f of SETTING_FIELDS) env[f.key] = !!config.ENV_SETTINGS[f.key] && !get("SELECT 1 AS x FROM settings WHERE key = ? AND value != ''", f.key);
  res.status(status).render('admin/settings', { title: 'Settings', groups: SETTING_GROUPS, v: values, stored, env, errors, methodCount: (() => { const m = payments.methods(); return m.crypto.length + (m.card ? 1 : 0) + (m.bank ? 1 : 0); })(), lastTest: get("SELECT id, to_addr, status, error, created_at FROM emails WHERE kind = 'test' ORDER BY id DESC LIMIT 1") });
}
// Secrets never travel back to the browser.
function publicValues(S) {
  const v = { ...S };
  for (const k of SECRET_KEYS) v[k] = '';
  return v;
}

router.get('/settings', (req, res) => settingsView(res, 200, publicValues(settings()), []));

router.post('/settings', (req, res, next) => {
  try {
    const cur = settings();
    const next_ = {};
    const errors = [];
    for (const f of SETTING_FIELDS) {
      const raw = req.body[f.key];
      if (f.type === 'bool') next_[f.key] = raw === '1' ? '1' : '0';
      else if (f.type === 'secret') {
        if (req.body[`clear_${f.key}`] === '1') next_[f.key] = '';
        else if (typeof raw === 'string' && raw.trim() !== '') next_[f.key] = raw.trim().slice(0, f.max);
      } else if (f.type === 'textarea') next_[f.key] = text(raw, f.max);
      else next_[f.key] = clean(raw, f.max);
      const v = next_[f.key];
      if (v === undefined) continue;
      if (f.required && v === '') errors.push(`${f.label} cannot be empty.`);
      if (f.type === 'number' && (!/^\d+$/.test(v) || Number(v) < f.min || Number(v) > f.max)) errors.push(`${f.label} must be a whole number between ${f.min} and ${f.max}.`);
      if (f.type === 'email' && v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) errors.push(`${f.label} is not a valid email address.`);
      if (f.wallet && /\s/.test(v)) errors.push(`${f.label} must not contain spaces.`);
    }
    next_.cert_prefix = next_.cert_prefix.toUpperCase();
    if (next_.cert_prefix && !/^[A-Z]{1,3}$/.test(next_.cert_prefix)) errors.push('The certificate ID prefix must be 1 to 3 letters.');
    if (next_.btc_usd_rate && !(Number(next_.btc_usd_rate.replace(',', '.')) > 0)) errors.push('The BTC/USD rate must be a positive number, or empty.');
    else if (next_.btc_usd_rate) next_.btc_usd_rate = String(Number(next_.btc_usd_rate.replace(',', '.')));
    if (errors.length) return settingsView(res, 422, publicValues({ ...cur, ...next_ }), errors);

    const changed = [];
    tx(() => {
      // Only values that differ are written, so settings supplied through the environment stay in charge until they are overridden here.
      for (const [k, v] of Object.entries(next_)) if (v !== cur[k]) { setSetting(k, v); changed.push(k); }
      const placeholder = WALLET_KEYS.some((k) => setting(k).startsWith('REPLACE-IN-ADMIN'));
      if ((placeholder ? '1' : '0') !== setting('wallets_are_placeholders')) setSetting('wallets_are_placeholders', placeholder ? '1' : '0');
    });
    if (changed.length) log(req, 'settings.update', 'settings', '', `Changed: ${changed.join(', ')}`);   // key names only, never values
    req.flash('ok', changed.length ? `Settings saved (${changed.length} changed). They apply immediately.` : 'Nothing was changed.');
    res.redirect('/admin/settings');
  } catch (e) { next(e); }
});

router.post('/settings/test-email', async (req, res, next) => {
  try {
    const to = clean(req.body.to, 160).toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) { req.flash('err', 'Enter a valid email address for the test message.'); return res.redirect('/admin/settings#mail'); }
    const r = await mail.sendTest(to);
    log(req, 'email.test', 'email', r.id, `${to}: ${r.status}`);
    flashMail(req, r);
    res.redirect('/admin/settings#mail');
  } catch (e) { next(e); }
});

// ---- emails -------------------------------------------------------------------------------
const EMAIL_STATES = ['sent', 'stored', 'failed'];
router.get('/emails', (req, res) => {
  const status = EMAIL_STATES.includes(req.query.status) ? req.query.status : '';
  const q = clean(req.query.q, 80);
  let where = '1 = 1';
  const params = [];
  if (status) { where += ' AND e.status = ?'; params.push(status); }
  if (q) { where += " AND (e.to_addr LIKE ? ESCAPE '\\' OR e.subject LIKE ? ESCAPE '\\' OR e.kind LIKE ? ESCAPE '\\')"; const l = likeTerm(q); params.push(l, l, l); }
  const { p, per, offset } = pageOf(req);
  const total = get(`SELECT COUNT(*) AS n FROM emails e WHERE ${where}`, ...params).n;
  const rows = all(`SELECT e.id, e.order_id, e.kind, e.to_addr, e.subject, e.status, e.error, e.created_at, o.order_no FROM emails e LEFT JOIN orders o ON o.id = e.order_id WHERE ${where} ORDER BY e.id DESC LIMIT ? OFFSET ?`, ...params, per, offset);
  res.render('admin/emails', { title: 'Emails', rows, f: { status, q }, states: EMAIL_STATES, pg: pager(req, total, p, per), smtp: !!setting('smtp_host') });
});
router.get('/emails/:id(\\d+)', (req, res) => {
  const email = get('SELECT e.*, o.order_no FROM emails e LEFT JOIN orders o ON o.id = e.order_id WHERE e.id = ?', int(req.params.id));
  if (!email) return notFound(res, 'That message');
  res.render('admin/email', { title: email.subject, email });
});
// The stored HTML, served on its own with a policy that runs nothing and loads nothing.
router.get('/emails/:id(\\d+)/html', (req, res) => {
  const email = get('SELECT html FROM emails WHERE id = ?', int(req.params.id));
  if (!email) return notFound(res, 'That message');
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  res.type('html').send(email.html);
});
router.post('/emails/:id(\\d+)/resend', async (req, res, next) => {
  try {
    const email = get('SELECT id, to_addr, kind FROM emails WHERE id = ?', int(req.params.id));
    if (!email) return notFound(res, 'That message');
    const r = await mail.resend(email.id);
    log(req, 'email.resend', 'email', email.id, `${email.kind} to ${email.to_addr}: ${r ? r.status : 'not sent'}`);
    flashMail(req, r);
    res.redirect(localPath(req.body.back, '/admin/emails'));
  } catch (e) { next(e); }
});

// ---- audit log ----------------------------------------------------------------------------
router.get('/audit', (req, res) => {
  const q = clean(req.query.q, 80);
  let where = '1 = 1';
  const params = [];
  if (q) { where += " AND (action LIKE ? ESCAPE '\\' OR actor LIKE ? ESCAPE '\\' OR entity_id LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\')"; const l = likeTerm(q); params.push(l, l, l, l); }
  const { p, per, offset } = pageOf(req);
  const total = get(`SELECT COUNT(*) AS n FROM audit WHERE ${where}`, ...params).n;
  res.render('admin/audit', { title: 'Audit log', rows: all(`SELECT * FROM audit WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, ...params, per, offset), f: { q }, pg: pager(req, total, p, per) });
});

// ---- security: password and two-factor sign-in ----------------------------------------------
function securityView(req, res, status, errors = []) {
  const a = adminRow();
  const pending = !a.totp_enabled && a.totp_secret !== '';
  const brand = setting('brand_name') || 'Admin';
  const uri = pending ? `otpauth://totp/${encodeURIComponent(brand)}:${encodeURIComponent(a.email)}?secret=${a.totp_secret}&issuer=${encodeURIComponent(brand)}&algorithm=SHA1&digits=6&period=30` : '';
  res.status(status).render('admin/security', {
    title: 'Security', errors, enabled: !!a.totp_enabled, pending,
    secret: pending ? a.totp_secret.replace(/(.{4})/g, '$1 ').trim() : '', qrSvg: pending ? qr.svg(uri, { fg: '#050707', bg: '#f2f0ea', quiet: 3 }) : '',
    created: a.created_at, expires: new Date(req.session.adm.exp).toISOString(),
    lastLogins: all("SELECT at, action, ip, detail FROM audit WHERE action IN ('admin.login', 'admin.login_failed') ORDER BY id DESC LIMIT 8"),
  });
}
// A wrong password on these forms counts like a failed sign-in.
function passwordOk(req, res) {
  if (lockedOut(req.ip)) { securityView(req, res, 429, [LOCK_MSG]); return false; }
  if (util.checkPassword(String(req.body.current || '').slice(0, 200), req.admin.pass_hash)) return true;
  countFail(req.ip);
  securityView(req, res, 422, ['The current password is not correct.']);
  return false;
}

router.get('/security', (req, res) => securityView(req, res, 200));

router.post('/security/password', (req, res, next) => {
  try {
    if (!passwordOk(req, res)) return;
    const pw = String(req.body.password || '');
    const errors = [];
    if (pw.length < 10) errors.push('The new password needs at least 10 characters.');
    if (pw.length > 200) errors.push('The new password is too long.');
    if (pw !== String(req.body.password2 || '')) errors.push('The two new passwords do not match.');
    if (errors.length) return securityView(req, res, 422, errors);
    run('UPDATE admin SET pass_hash = ? WHERE id = 1', util.hashPassword(pw));
    req.session.adm.v = stamp(adminRow());                 // this session stays valid, every other one ends
    log(req, 'admin.password_changed', 'admin', '1', 'Other sessions were signed out');
    req.flash('ok', 'Password changed. Any other session was signed out.');
    res.redirect('/admin/security');
  } catch (e) { next(e); }
});

router.post('/security/totp/start', (req, res) => {
  if (req.admin.totp_enabled) return res.redirect('/admin/security');
  run('UPDATE admin SET totp_secret = ?, totp_enabled = 0 WHERE id = 1', util.newTotpSecret());
  log(req, 'admin.totp_setup_started', 'admin', '1');
  res.redirect('/admin/security#two-factor');
});
router.post('/security/totp/cancel', (req, res) => {
  if (req.admin.totp_enabled) return res.redirect('/admin/security');
  run("UPDATE admin SET totp_secret = '' WHERE id = 1");
  log(req, 'admin.totp_setup_cancelled', 'admin', '1');
  res.redirect('/admin/security');
});
router.post('/security/totp/confirm', (req, res) => {
  const a = req.admin;
  if (a.totp_enabled || !a.totp_secret) return res.redirect('/admin/security');
  if (lockedOut(req.ip)) return securityView(req, res, 429, [LOCK_MSG]);
  if (!util.totpVerify(a.totp_secret, req.body.code)) {
    countFail(req.ip);
    return securityView(req, res, 422, ['That code is not valid. Check the clock of the phone and enter the current 6-digit code.']);
  }
  run('UPDATE admin SET totp_enabled = 1 WHERE id = 1');
  log(req, 'admin.totp_enabled', 'admin', '1');
  req.flash('ok', 'Two-factor sign-in is on. The next sign-in asks for a code.');
  res.redirect('/admin/security');
});
router.post('/security/totp/disable', (req, res) => {
  if (!req.admin.totp_enabled) return res.redirect('/admin/security');
  if (!passwordOk(req, res)) return;
  run("UPDATE admin SET totp_enabled = 0, totp_secret = '' WHERE id = 1");
  log(req, 'admin.totp_disabled', 'admin', '1');
  req.flash('warn', 'Two-factor sign-in is off. The account is protected by the password only.');
  res.redirect('/admin/security');
});

router.use((req, res) => notFound(res, 'That page'));

module.exports = router;
