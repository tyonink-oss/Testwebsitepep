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
const { reportPdf } = require('../pdf');

const router = express.Router();

// ---- small helpers ------------------------------------------------------------------------
const SESSION_MS = 12 * 60 * 60 * 1000;
// Only a string is read as text; anything else (a list, or an object built from a crafted field name) reads as empty.
const clean = (v, n = 200) => (typeof v === 'string' ? v : '').trim().replace(/\s+/g, ' ').slice(0, n);
const text = (v, n = 4000) => (typeof v === 'string' ? v : '').replace(/\r\n?/g, '\n').trim().slice(0, n);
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
// Ties a session to the current password and second factor: changing the password, or turning two-factor
// sign-in on or off, ends every other session.
const stamp = (a) => util.sha256(`${a.pass_hash}:${a.totp_enabled ? a.totp_secret : ''}`).slice(0, 12);
// Signing in always starts a new session ID, so an ID planted in the browser beforehand is worth nothing.
function startSession(req, a) {
  req.regenerateSession();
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
// The account itself also has a limit, whatever the connection: 20 failures per 15 minutes. A connection that
// signed in successfully before is held back only by its own limit, so failures from elsewhere cannot lock the
// administrator out.
const ACCOUNT_MAX = 20;
const accountFails = { n: 0, reset: 0 };
const knownIps = new Map();                                // ip -> until when it counts as the administrator's own
const accountLocked = (ip) => Date.now() <= accountFails.reset && accountFails.n >= ACCOUNT_MAX && !(knownIps.get(ip) > Date.now());
function countAccountFail() {
  const t = Date.now();
  if (t > accountFails.reset) { accountFails.n = 0; accountFails.reset = t + LOGIN_WINDOW; }
  accountFails.n += 1;
}
function rememberIp(ip) {
  knownIps.delete(ip);
  knownIps.set(ip, Date.now() + 30 * 24 * 60 * 60 * 1000);
  if (knownIps.size > 50) knownIps.delete(knownIps.keys().next().value);
}
const ACCOUNT_LOCK_MSG = 'Sign-in to this account is paused for 15 minutes after many failed attempts. Try again later.';

// The admin's own wording for the stages of an order, and the dot each one gets.
const LABELS = { awaiting_payment: 'Awaiting payment', paid: 'Paid', in_transit: 'In transit', received: 'Received', in_analysis: 'In analysis', analysis_complete: 'Report due', certificate_issued: 'Report published', cancelled: 'Cancelled', refunded: 'Refunded' };
const STEP_LABELS = { awaiting_payment: 'Placed', paid: 'Paid', in_transit: 'In transit', received: 'Received', in_analysis: 'In analysis', analysis_complete: 'Analysis complete', certificate_issued: 'Report published' };
const MOVE_LABELS = { paid: 'Mark as paid', in_transit: 'Mark in transit', received: 'Mark received', in_analysis: 'Start analysis', analysis_complete: 'Analysis complete', certificate_issued: 'Mark report published', refunded: 'Mark as refunded', cancelled: 'Cancel order' };
const STT = { awaiting_payment: 'pay', paid: 'paid', in_transit: 'way', received: 'lab', in_analysis: 'lab', analysis_complete: 'rep', certificate_issued: 'done', cancelled: 'off', refunded: 'off' };

router.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.locals.labels = LABELS;
  res.locals.stt = STT;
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
    if (accountLocked(req.ip)) return view(429, ACCOUNT_LOCK_MSG);
    const email = clean(req.body.email, 160).toLowerCase();
    const password = String(req.body.password || '').slice(0, 200);
    const passOk = util.checkPassword(password, a.pass_hash);
    const credOk = passOk && safeEqual(email, a.email);
    // a code is accepted once: its time step must be later than the last one used
    const step = credOk && a.totp_enabled ? util.totpMatch(a.totp_secret, req.body.code, a.totp_last_step) : 0;
    const ok = credOk && (!a.totp_enabled || step > 0);
    if (!ok) {
      countFail(req.ip); countAccountFail();
      // The typed values are deliberately not recorded: a password typed into the wrong field must not reach the log.
      audit('anonymous', 'admin.login_failed', 'admin', '1', credOk ? 'Second factor rejected' : 'Credentials rejected', req.ip);
      return view(401, a.totp_enabled ? 'Email, password or code not accepted.' : 'Email or password not accepted.', credOk ? email : '');
    }
    loginFails.delete(req.ip);
    rememberIp(req.ip);
    if (step) run('UPDATE admin SET totp_last_step = ? WHERE id = 1', step);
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
  res.locals.admin = { email: a.email, totp: !!a.totp_enabled, initials: a.email.replace(/[^a-z]/gi, '').slice(0, 2).toUpperCase() || 'A' };
  res.locals.csrf = req.session.adm.csrf;
  // The number next to "Orders": orders that wait for the laboratory to do something, a lost report included.
  res.locals.todo = get(`SELECT COUNT(*) AS n FROM orders o WHERE o.status IN ('awaiting_payment', 'analysis_complete') OR ${REVOKED_OPEN_SQL('o')}`).n;
  next();
});
// CSRF: every POST carries the session token, in the body or (multipart forms) in the query string.
router.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const sent = (req.body && typeof req.body._csrf === 'string' && req.body._csrf) || (typeof req.query._csrf === 'string' && req.query._csrf) || '';
  if (!safeEqual(sent, req.session.adm.csrf)) return fail(res, 403, 'Request rejected', 'The form token is missing or out of date. Go back, reload the page and send the form again.');
  next();
});

// The session row is deleted, so a copy of the cookie stops working too.
router.post('/logout', (req, res) => {
  log(req, 'admin.logout', 'admin', '1');
  req.destroySession();
  res.redirect('/admin/login');
});

// ---- dashboard ----------------------------------------------------------------------------
const OPEN_SQL = "status NOT IN ('cancelled','refunded','certificate_issued')";
const LAB_STATUSES = ['received', 'in_analysis', 'analysis_complete'];
// An order that completed and then lost a report (revokedOpen below, in SQL): it is work to do again, so it counts
// as open, as a report due and in the number next to "Orders". `o` is the alias of the orders table.
const REVOKED_OPEN_SQL = (o) => `(${o}.status = 'certificate_issued' AND EXISTS (SELECT 1 FROM order_samples rs WHERE rs.order_id = ${o}.id
  AND EXISTS (SELECT 1 FROM certificates rc WHERE rc.sample_id = rs.id AND rc.status = 'revoked') AND NOT EXISTS (SELECT 1 FROM certificates rc WHERE rc.sample_id = rs.id AND rc.status = 'active')))`;
const revokedOrders = () => get(`SELECT COUNT(*) AS n FROM orders o WHERE ${REVOKED_OPEN_SQL('o')}`).n;

// The example order is sample data: it never counts as revenue or towards the turnaround.
function revenueSince(sinceIso) {
  return get(`SELECT COALESCE(SUM(o.total_cents), 0) AS cents, COUNT(*) AS n FROM orders o
    JOIN (SELECT order_id, MIN(at) AS at FROM order_events WHERE status = 'paid' GROUP BY order_id) p ON p.order_id = o.id
    WHERE o.status NOT IN ('refunded','cancelled') AND o.is_demo = 0 AND p.at >= ?`, sinceIso);
}
function realTurnaround() {
  return store.liveStats().turnaround;                     // working days, the same figure as on the home page
}
function setupChecklist(S, a) {
  const m = payments.methods(S);
  const demo = get('SELECT COUNT(*) AS n FROM certificates WHERE is_demo = 1').n;
  const exampleNo = orders.exampleOrderNo();
  return {
    demo, exampleNo,
    items: [
      { ok: !!(S.company_name && S.company_address && S.contact_email), label: 'Company details', todo: 'Company name, address or contact email is missing. The public pages, reports and emails show "Company details coming soon" until they are filled in.', href: '/admin/settings#company' },
      { ok: !!S.lab_address, label: 'Laboratory shipping address', todo: 'Customers cannot be told where to send samples.', href: '/admin/settings#laboratory' },
      { ok: m.any, label: 'Payment method', todo: 'No payment method is available, so nobody can check out.', href: '/admin/settings#payments' },
      { ok: S.wallets_are_placeholders !== '1', label: 'Wallet addresses', todo: 'The wallet addresses are still placeholders. Payments sent to them are lost.', href: '/admin/settings#payments' },
      { ok: !!S.smtp_host, label: 'Outgoing mail (SMTP)', todo: 'SMTP is not configured. Messages are only stored in the outbox and never reach the customer.', href: '/admin/settings#mail' },
      { ok: !!a.totp_enabled, label: 'Two-factor sign-in', todo: 'The admin account is protected by a password only.', href: '/admin/security' },
      { ok: demo === 0, label: 'Sample reports', todo: `${demo} sample report${demo === 1 ? ' is' : 's are'} still present${exampleNo ? ', and the example order' : ''}. Remove ${demo === 1 && !exampleNo ? 'it' : 'them'} before real results are published.`, purge: true },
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
  const replace = revokedOrders();
  res.render('admin/dashboard', {
    title: 'Dashboard',
    open: get(`SELECT COUNT(*) AS n FROM orders o WHERE o.${OPEN_SQL} OR ${REVOKED_OPEN_SQL('o')}`).n,
    // "Report due" also counts the orders whose report was revoked and needs a replacement, and lists both
    stages: ['awaiting_payment', 'paid', 'in_transit', 'received', 'in_analysis', 'analysis_complete'].map((s) => (s === 'analysis_complete'
      ? { status: s, filter: replace ? 'reports' : s, n: (byStatus[s] || 0) + replace, replace } : { status: s, filter: s, n: byStatus[s] || 0 })),
    revenue: { today: revenueSince(dayStart), month: revenueSince(new Date(Date.now() - 30 * 86400000).toISOString()), all: revenueSince('') },
    turnaround: realTurnaround(), target: live.target,
    // n_revoked: samples whose report was revoked and not replaced, so the order is shown as "Report revoked"
    recent: all(`SELECT o.*, (SELECT COUNT(*) FROM order_samples WHERE order_id = o.id) AS n_samples, (SELECT COUNT(*) FROM order_samples s WHERE s.order_id = o.id
      AND EXISTS (SELECT 1 FROM certificates c WHERE c.sample_id = s.id AND c.status = 'revoked') AND NOT EXISTS (SELECT 1 FROM certificates c WHERE c.sample_id = s.id AND c.status = 'active')) AS n_revoked
      FROM orders o ORDER BY o.id DESC LIMIT 8`),
    latestCerts: store.certificateRows({ limit: 6 }),
    // every real report ever issued (revoked ones included, and said so), how many of them are listed publicly, and
    // the samples they are for: the home page's "Samples analysed" (a revoked report and its replacement are one sample)
    realCerts: { ...get(`SELECT COUNT(*) AS issued, COALESCE(SUM(status = 'revoked'), 0) AS revoked, COALESCE(SUM(status = 'active' AND is_public = 1), 0) AS listed FROM certificates WHERE is_demo = 0`), samples: live.analysed },
    check, todoCount: check.items.filter((i) => !i.ok).length,
  });
});

router.post('/samples/purge', (req, res, next) => {
  try {
    const files = all("SELECT lab_report_file AS f FROM certificates WHERE is_demo = 1 AND lab_report_file != ''").map((r) => r.f);
    const { reports: n, orders: o } = seed.purgeSampleData();
    for (const f of files) removeReportFile(f);
    // corrections that were being drafted for a removed sample report go with it, and so do drafts for a sample of the example order
    for (const d of certs.drafts.list()) {
      if ((d.mode === 'revise' && !get('SELECT 1 AS x FROM certificates WHERE public_id = ?', d.public_id))
        || (d.mode === 'order' && !get('SELECT 1 AS x FROM order_samples WHERE id = ?', d.sample_id))) discardDraft(d);
    }
    const what = `${n} sample report${n === 1 ? '' : 's'}${o ? ` and the example order` : ''}`;
    log(req, 'samples.purge', 'certificate', '', `${what} removed`);
    req.flash('ok', `${what.charAt(0).toUpperCase()}${what.slice(1)} removed.`);
    res.redirect(localPath(req.body.back, '/admin'));
  } catch (e) { next(e); }
});

// Adds the example order (one order through every step, with a sample report) when there is none.
router.post('/samples/example-order', (req, res, next) => {
  try {
    const existing = orders.exampleOrderNo();
    if (existing) { req.flash('warn', `The example order ${existing} exists already.`); return res.redirect(`/admin/orders/${existing}`); }
    const made = seed.seedExampleOrder();
    if (!made) { req.flash('err', 'No example order was created: none of the tests it uses (semaglutide, tirzepatide, retatrutide, BPC-157) is active in the catalog.'); return res.redirect('/admin'); }
    log(req, 'samples.example_order', 'order', made.orderNo, `Example order added, with sample report ${made.publicId}`);
    req.flash('ok', `Example order ${made.orderNo} added, with sample report ${made.publicId}. “Remove” under Sample reports on the dashboard deletes it again.`);
    res.redirect(`/admin/orders/${made.orderNo}`);
  } catch (e) { next(e); }
});

// ---- orders -------------------------------------------------------------------------------
// The KPI tiles on the orders page count two stages each; these filters list exactly what a tile counted.
const STATUS_GROUPS = { onway: ['paid', 'in_transit'], lab: ['received', 'in_analysis'] };
// "reports" is what the "Reports to write" tile counts; "revoked" are the completed orders that lost a report, which
// "Done" (certificate_issued) leaves out.
function orderFilter(query) {
  const group = typeof query.status === 'string' && Object.hasOwn(STATUS_GROUPS, query.status);
  const status = ['open', 'reports', 'revoked'].includes(query.status) || group || orders.STATUSES.includes(query.status) ? query.status : '';
  const q = clean(query.q, 80);
  let where = '1 = 1';
  const params = [];
  if (status === 'open') where += ` AND (o.${OPEN_SQL} OR ${REVOKED_OPEN_SQL('o')})`;
  else if (status === 'reports') where += ` AND (o.status = 'analysis_complete' OR ${REVOKED_OPEN_SQL('o')})`;
  else if (status === 'revoked') where += ` AND ${REVOKED_OPEN_SQL('o')}`;
  else if (status === 'certificate_issued') where += ` AND o.status = 'certificate_issued' AND NOT ${REVOKED_OPEN_SQL('o')}`;
  else if (group) { where += ` AND o.status IN (${STATUS_GROUPS[status].map(() => '?').join(',')})`; params.push(...STATUS_GROUPS[status]); }
  else if (status) { where += ' AND o.status = ?'; params.push(status); }
  if (q) {
    // "ORD SEH5V", "ord-seh5v" and "seh5v" all find ORD-SEH5V, as on the public tracking page
    where += ` AND (o.order_no = ? OR o.order_no LIKE ? ESCAPE '\\' OR o.email LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM users u WHERE u.id = o.user_id AND u.email LIKE ? ESCAPE '\\')
      OR EXISTS (SELECT 1 FROM order_samples s WHERE s.order_id = o.id AND (s.sample_code LIKE ? ESCAPE '\\' OR s.test_name LIKE ? ESCAPE '\\')))`;
    params.push(orders.normalizeOrderNo(q), likeTerm(q.replace(/\s+/g, '')), likeTerm(q), likeTerm(q), likeTerm(q.replace(/\s+/g, '')), likeTerm(q));
  }
  return { status, q, where, params };
}
const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;                // spreadsheet formula injection
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const parseAddons = (json) => { try { const a = JSON.parse(json); return Array.isArray(a) ? a : []; } catch { return []; } };
const draftKeyOf = (sampleId) => `sample-${sampleId}`;

// What the laboratory does next with an order: a link to the right page, or a one-step move.
// "Write report" for a sample without a draft is a POST (kind 'start'): starting a draft changes data.
function nextStep(o, samples, drafted = new Set()) {
  const open = samples.filter((s) => !s.cert);
  const order = `/admin/orders/${o.order_no}`;
  const write = () => (open.length === 1 && !drafted.has(open[0].id) ? { kind: 'start', primary: true, label: 'Write report', sample: open[0].id } : { kind: 'link', primary: true, label: 'Write report', href: open.length === 1 ? `/admin/certificates/new?sample=${open[0].id}` : `${order}#samples` });
  if (o.status === 'awaiting_payment') return { kind: 'link', label: 'Mark as paid', href: `${order}#next` };
  if (o.status === 'paid' || o.status === 'in_transit') return { kind: 'post', label: 'Mark received', status: 'received' };
  if (o.status === 'received') return { kind: 'post', label: 'Start analysis', status: 'in_analysis' };
  if (o.status === 'in_analysis') return { kind: 'post', label: 'Analysis complete', status: 'analysis_complete' };
  if (o.status === 'analysis_complete') return write();
  if (o.status === 'certificate_issued') {
    if (open.length) return write();
    return { kind: 'link', label: 'View report', href: samples.length === 1 && samples[0].cert ? `/admin/certificates/${samples[0].cert}` : `${order}#samples` };
  }
  return { kind: 'link', label: 'Open', href: order };
}
const payLine = (o) => (o.pay_method === 'crypto' && o.pay_amount ? `${o.pay_amount} ${o.pay_asset}` : util.money(o.total_cents));
const payState = (o) => (o.status === 'awaiting_payment' ? { ok: false, text: 'not seen yet' } : o.status === 'cancelled' ? { ok: false, text: 'cancelled' } : o.status === 'refunded' ? { ok: false, text: 'refunded' } : { ok: true, text: o.pay_reference ? 'matched' : 'confirmed' });

router.get('/orders', (req, res) => {
  const f = orderFilter(req.query);
  const { p, per, offset } = pageOf(req);
  const total = get(`SELECT COUNT(*) AS n FROM orders o WHERE ${f.where}`, ...f.params).n;
  const rows = all(`SELECT o.*, u.email AS user_email FROM orders o LEFT JOIN users u ON u.id = o.user_id WHERE ${f.where} ORDER BY o.id DESC LIMIT ? OFFSET ?`, ...f.params, per, offset);
  const samples = rows.length ? all(`SELECT s.id, s.order_id, s.test_name, s.addons,
      (SELECT public_id FROM certificates c WHERE c.sample_id = s.id AND c.status = 'active' ORDER BY c.id DESC LIMIT 1) AS cert,
      EXISTS (SELECT 1 FROM certificates c WHERE c.sample_id = s.id AND c.status = 'revoked') AS revoked
    FROM order_samples s WHERE s.order_id IN (${rows.map(() => '?').join(',')}) ORDER BY s.id`, ...rows.map((o) => o.id)) : [];
  const drafted = new Set(certs.drafts.list().filter((d) => d.mode === 'order').map((d) => d.sample_id));
  for (const o of rows) {
    const mine = samples.filter((s) => s.order_id === o.id);
    const addons = [...new Set(mine.flatMap((s) => parseAddons(s.addons).map((a) => a.name)))];
    o.what = mine.map((s) => s.test_name).join(', ') || 'No samples';
    o.sub = `${mine.length} sample${mine.length === 1 ? '' : 's'}${addons.length ? ` · ${addons.join(', ')}` : ''}`;
    o.who = o.user_email ? { main: o.user_email, sub: 'account' } : { main: 'Guest', sub: o.email || 'no email' };
    o.pay = { line: payLine(o), ...payState(o) };
    o.next = nextStep(o, mine, drafted);
    o.revoked = o.status === 'certificate_issued' && mine.some((s) => !s.cert && s.revoked);
  }
  const n = {};
  for (const r of all('SELECT status, COUNT(*) AS n FROM orders GROUP BY status')) n[r.status] = r.n;
  const count = (s) => n[s] || 0;
  const all_ = Object.values(n).reduce((a, b) => a + b, 0);
  const revoked = revokedOrders();
  const u = new URLSearchParams();
  if (f.status) u.set('status', f.status);
  if (f.q) u.set('q', f.q);
  const qs = (status) => { const x = new URLSearchParams(); if (status) x.set('status', status); if (f.q) x.set('q', f.q); const t = x.toString(); return t ? `?${t}` : ''; };
  // an order that lost its report is not done: "Done" leaves it out, and "Report due" lists it with the orders whose
  // analysis is complete (the "reports" filter), as the dashboard's "Report due" does, so the tabs account for every order
  const tabs = [{ status: '', label: 'All', n: all_ }].concat(orders.FLOW.map((s) => (s === 'certificate_issued' ? { status: s, label: 'Done', n: count(s) - revoked }
    : s === 'analysis_complete' ? { status: 'reports', label: LABELS[s], n: count(s) + revoked, also: s } : { status: s, label: LABELS[s], n: count(s) })))
    .concat(['cancelled', 'refunded'].filter((s) => count(s) || f.status === s).map((s) => ({ status: s, label: LABELS[s], n: count(s) })))
    .map((t) => ({ ...t, href: `/admin/orders${qs(t.status)}`, on: f.status === t.status || (!!t.also && f.status === t.also) }));
  // A filter that no tab shows (a tile, or "Open orders" on the dashboard) is named in the tab row, with a link that clears it.
  const groupCount = (list) => list.reduce((sum, s) => sum + count(s), 0);
  const group = f.status === 'open' ? { label: 'Open orders', n: all_ - groupCount(['cancelled', 'refunded', 'certificate_issued']) + revoked, stages: 'Not cancelled, refunded or completed' }
    : f.status === 'revoked' ? { label: 'Report revoked', n: revoked, stages: 'Completed orders whose report was revoked and not replaced yet' }
    : Object.hasOwn(STATUS_GROUPS, f.status) ? { label: f.status === 'onway' ? 'Paid, sample on its way' : 'In the lab', n: groupCount(STATUS_GROUPS[f.status]), stages: STATUS_GROUPS[f.status].map((s) => LABELS[s]).join(' and ') } : null;
  if (group) group.clear = `/admin/orders${qs('')}`;
  res.render('admin/orders', {
    title: 'Orders', rows, f, tabs, group, pg: pager(req, total, p, per), exportQs: u.toString(), back: `/admin/orders${u.toString() ? `?${u.toString()}` : ''}`,
    kp: {
      awaiting: count('awaiting_payment'), onway: count('paid') + count('in_transit'), lab: count('received') + count('in_analysis'),
      // samples without an active report: of orders whose analysis is complete, and of completed orders that lost a report
      reports: get(`SELECT COUNT(*) AS n FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE NOT EXISTS (SELECT 1 FROM certificates c WHERE c.sample_id = s.id AND c.status = 'active')
        AND (o.status = 'analysis_complete' OR (o.status = 'certificate_issued' AND EXISTS (SELECT 1 FROM certificates c WHERE c.sample_id = s.id AND c.status = 'revoked')))`).n,
    },
    hasSample: !!get('SELECT 1 AS x FROM certificates WHERE is_demo = 1 LIMIT 1'),
  });
});

router.get('/orders.csv', (req, res) => {
  const f = orderFilter(req.query);
  const rows = all(`SELECT o.*, ${REVOKED_OPEN_SQL('o')} AS revoked_open FROM orders o WHERE ${f.where} ORDER BY o.id DESC`, ...f.params);
  // the samples with their laboratory numbers and add-ons, and every report of the order with its state, as the admin shows them
  const byOrder = (list) => { const m = new Map(); for (const x of list) { if (!m.has(x.order_id)) m.set(x.order_id, []); m.get(x.order_id).push(x); } return m; };
  const samples = byOrder(all(`SELECT s.order_id, s.sample_code, s.test_name, s.lab_no, s.addons FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE ${f.where} ORDER BY s.id`, ...f.params));
  const reports = byOrder(all(`SELECT s.order_id, c.public_id, c.status FROM certificates c JOIN order_samples s ON s.id = c.sample_id JOIN orders o ON o.id = s.order_id WHERE ${f.where} ORDER BY c.id`, ...f.params));
  const head = ['order_no', 'created_at', 'status', 'email', 'pay_method', 'pay_asset', 'pay_amount', 'pay_reference', 'total', 'samples', 'lab_numbers', 'addons', 'reports', 'example'];
  const lines = [head.join(',')].concat(rows.map((o) => {
    const mine = samples.get(o.id) || [];
    const addons = [...new Set(mine.flatMap((s) => parseAddons(s.addons).map((a) => a.name)))];
    return [o.order_no, o.created_at, o.revoked_open ? 'report_revoked' : o.status, o.email, o.pay_method, o.pay_asset, o.pay_amount, o.pay_reference, dollars(o.total_cents),
      mine.map((s) => `${s.sample_code} ${s.test_name}`).join('; '), mine.map((s) => s.lab_no).filter(Boolean).join('; '), addons.join('; '),
      (reports.get(o.id) || []).map((r) => `${r.public_id}:${r.status}`).join('; '), o.is_demo ? 'yes' : 'no'].map(csvCell).join(',');
  }));
  log(req, 'orders.export', 'order', '', `${rows.length} rows${f.status ? `, status ${f.status}` : ''}${f.q ? ', filtered by search' : ''}`);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="orders-${today()}.csv"`);
  res.send(lines.join('\r\n') + '\r\n');
});

const orderByNo = (no) => get('SELECT * FROM orders WHERE order_no = ?', orders.normalizeOrderNo(no));
const activeCertOf = (sampleId) => get("SELECT public_id FROM certificates WHERE sample_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1", sampleId);
// A report can be written while the sample is in the laboratory, or to replace a revoked one.
const canCertify = (order, sampleId) => !activeCertOf(sampleId) && (LAB_STATUSES.includes(order.status) || order.status === 'certificate_issued');
const allCertified = (orderId) => get(`SELECT COUNT(*) AS n FROM order_samples s WHERE s.order_id = ? AND NOT EXISTS (SELECT 1 FROM certificates c WHERE c.sample_id = s.id AND c.status = 'active')`, orderId).n === 0;
// An order that completed and then lost a report: some sample has a revoked report and no active one. The order
// page, the report page, the dashboard and the orders list all call such an order "Report revoked".
const revokedOpen = (orderId) => !!get(`SELECT 1 AS x FROM order_samples s WHERE s.order_id = ? AND EXISTS (SELECT 1 FROM certificates c WHERE c.sample_id = s.id AND c.status = 'revoked')
  AND NOT EXISTS (SELECT 1 FROM certificates c WHERE c.sample_id = s.id AND c.status = 'active') LIMIT 1`, orderId);
const shortDay = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }); };

// The note the order page writes when the customer marks the sample as shipped (src/routes/checkout.js).
const CUSTOMER_SHIPPED = 'Marked as shipped by the customer';
// The box at the top of an order: the one thing to do now.
function nextBox(order, samples, events = []) {
  const open = samples.filter((s) => s.canCertify);
  const n = open.length;
  const carrier = order.inbound_carrier ? ` with ${order.inbound_carrier}` : '';
  switch (order.status) {
    case 'awaiting_payment': return { title: 'Next step: confirm the payment', text: order.pay_method === 'crypto' ? `Look for exactly ${order.pay_amount} ${order.pay_asset}${order.pay_network ? ` on ${order.pay_network}` : ''}. The amount is unique among open orders.` : `Expected: ${util.money(order.total_cents)} by ${order.pay_method === 'bank' ? 'bank transfer' : 'card'}.`, pay: true };
    case 'paid': return { title: 'Next step: wait for the sample', text: 'The customer has the shipping instructions. Mark the order as received when the parcel arrives.', move: 'received' };
    // only the customer's own "shipped" is told as theirs; a move made here in the admin says so
    case 'in_transit': {
      const e = events.filter((x) => x.status === 'in_transit').pop();
      return { title: 'Next step: log the sample in', text: e && e.note === CUSTOMER_SHIPPED ? `The customer marked the sample as shipped${carrier}. Mark it as received when it arrives.` : `The lab marked the order as in transit${carrier}. Mark it as received when the sample arrives.`, move: 'received' };
    }
    case 'received': return { title: 'Next step: start the analysis', text: `${samples.length} sample${samples.length === 1 ? ' is' : 's are'} logged in and waiting.`, move: 'in_analysis' };
    case 'in_analysis': return { title: 'Next step: finish the analysis', text: 'Mark the analysis as complete when every measurement is done. The report can already be drafted.', move: 'analysis_complete', write: open[0] };
    case 'analysis_complete': return n ? { title: `Next step: write and publish the report${n === 1 ? '' : 's'}`, text: `The analysis is complete. The customer is waiting for ${n === 1 ? 'one report' : `${n} reports`}.`, write: open[0] } : { title: 'Every sample has a report', text: 'Mark the order as complete.', move: 'certificate_issued' };
    case 'certificate_issued': return n ? { title: 'A report was revoked: write its replacement', text: `${n} sample${n === 1 ? ' has' : 's have'} no active report.`, write: open[0] } : { title: 'This order is complete', text: `Every sample has a published report.`, done: true };
    case 'cancelled': return { title: 'This order was cancelled', text: 'Nothing is due and nothing more happens with it.', done: true };
    default: return { title: 'This order was refunded', text: 'The refund itself is sent outside this system.', done: true };
  }
}

router.get('/orders/:no', (req, res) => {
  const order = orderByNo(req.params.no);
  if (!order) return notFound(res, 'That order');
  if (order.order_no !== req.params.no) return res.redirect(`/admin/orders/${order.order_no}`);
  // the laboratory number goes with the sample from its receipt on (an order received before that rule gets it here)
  const received = orders.RECEIVED.includes(order.status);
  // every report of the order, revoked ones and their replacements included
  const reports = all(`SELECT c.id, c.public_id, c.sample_id, c.status, c.created_at, c.revoked_at, c.revoke_reason FROM certificates c JOIN order_samples s ON s.id = c.sample_id
    WHERE s.order_id = ? ORDER BY c.id`, order.id);
  const samples = orders.samplesOf(order.id).map((s) => ({
    ...s, canCertify: canCertify(order, s.id), activeCert: s.cert && s.cert.status === 'active' ? s.cert.public_id : '', hasDraft: !!certs.drafts.load(draftKeyOf(s.id)),
    lab_no: s.lab_no || (received ? orders.labNumber(s.id) : ''), reports: reports.filter((c) => c.sample_id === s.id),
  }));
  const events = orders.eventsOf(order.id);
  // History: the status steps and, as on the customer's order page, every report issued, corrected and revoked
  const codeOf = (c) => (samples.length > 1 ? `sample ${(samples.find((s) => s.id === c.sample_id) || {}).sample_code || ''}` : '');
  const history = events.slice().reverse().map((e) => ({ title: e.status === 'awaiting_payment' ? 'Order placed' : STEP_LABELS[e.status] || LABELS[e.status] || e.status, note: e.note === 'Order placed' ? '' : e.note, at: e.at }));
  const corrections = reports.length ? all(`SELECT r.certificate_id, r.rev, r.issued_at, r.change_note FROM cert_revisions r WHERE r.rev > 1 AND r.certificate_id IN (${reports.map(() => '?').join(',')}) ORDER BY r.id`, ...reports.map((c) => c.id)) : [];
  for (const c of reports) {
    const replaces = reports.some((x) => x.sample_id === c.sample_id && x.id < c.id && x.status === 'revoked');
    history.push({ title: replaces ? 'Replacement report issued' : 'Report issued', cert: c.public_id, note: codeOf(c), at: c.created_at });
    for (const r of corrections.filter((x) => x.certificate_id === c.id)) history.push({ title: 'Report corrected', cert: c.public_id, note: [`revision ${r.rev}`, r.change_note].filter(Boolean).join(' · '), at: r.issued_at });
    if (c.status === 'revoked') history.push({ title: 'Report revoked', cert: c.public_id, note: [codeOf(c), c.revoke_reason ? `Reason: ${certs.sentence(c.revoke_reason)}` : ''].filter(Boolean).join(' · '), at: c.revoked_at || c.created_at });
  }
  history.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));        // newest first; entries of the same moment keep their order
  const reached = orders.FLOW.indexOf(order.status);
  const closed = reached < 0;                                 // cancelled or refunded
  const lastReached = closed ? Math.max(0, ...events.map((e) => orders.FLOW.indexOf(e.status))) : reached;
  const steps = orders.FLOW.map((s, i) => {
    const e = events.find((x) => x.status === s);
    const done = order.status === 'certificate_issued' ? true : i < lastReached || (closed && i <= lastReached && !!e);
    return { label: STEP_LABELS[s], date: e ? shortDay(e.at) : '', cls: done ? 'd' : !closed && i === reached ? 'c' : '' };
  });
  const moves = orders.allowed(order.status).filter((s) => s !== 'paid' || order.status !== 'awaiting_payment');
  res.render('admin/order', {
    title: `Order ${order.order_no}`, order, samples, history, steps, closed,
    revoked: order.status === 'certificate_issued' && revokedOpen(order.id),
    next: (() => { const n = nextBox(order, samples, events); if (n.move) n.moveLabel = MOVE_LABELS[n.move]; return n; })(),
    moves: moves.map((s) => ({ status: s, label: MOVE_LABELS[s], danger: s === 'refunded' || s === 'cancelled', blocked: s === 'certificate_issued' && !allCertified(order.id) })),
    canPay: order.status === 'awaiting_payment',
    account: order.user_id ? get('SELECT id, email, name FROM users WHERE id = ?', order.user_id) : null,
    addonCount: samples.reduce((sum, s) => sum + s.addons.length, 0),
    emails: all('SELECT id, kind, to_addr, subject, status, error, created_at FROM emails WHERE order_id = ? ORDER BY id DESC', order.id),
    kinds: mail.ORDER_EMAIL_KINDS, stepLabels: STEP_LABELS,
    placeholders: setting('wallets_are_placeholders') === '1',
    receivedAt: (events.find((e) => e.status === 'received') || {}).at || '',
    payState: payState(order),
  });
});

router.post('/orders/:no/status', async (req, res, next) => {
  try {
    const order = orderByNo(req.params.no);
    if (!order) return notFound(res, 'That order');
    const back = localPath(req.body.back, `/admin/orders/${order.order_no}`);
    const status = String(req.body.status || '');
    if (!orders.allowed(order.status).includes(status)) {
      req.flash('err', `Order ${order.order_no} is "${LABELS[order.status]}" and cannot be moved to "${LABELS[status] || status}".`);
      return res.redirect(back);
    }
    if (status === 'certificate_issued' && !allCertified(order.id)) {
      req.flash('err', 'Not every sample has a published report yet. Publish the missing reports; the order then completes by itself.');
      return res.redirect(back);
    }
    const notify = req.body.notify === '1';
    const lastMail = get('SELECT COALESCE(MAX(id), 0) AS id FROM emails').id;
    await orders.setStatus(order.id, status, {
      actor: req.admin.email, ip: req.ip, note: clean(req.body.note, 300), notify,
      reference: clean(req.body.reference, 120) || undefined, carrier: clean(req.body.carrier, 40), tracking: clean(req.body.tracking, 60),
    });
    // What actually happened to the message: sent, only stored (no SMTP), failed, or none at all.
    const mailed = notify && order.email ? get('SELECT status, error FROM emails WHERE order_id = ? AND kind = ? AND id > ? ORDER BY id DESC LIMIT 1', order.id, status, lastMail) : null;
    const mailText = !order.email ? ' The order has no email address, so nobody was emailed.' : !notify ? ' The customer was not emailed.' : mailed ? mailNote(mailed) : ' No email was created.';
    req.flash((mailed && mailed.status === 'sent') || !notify || !order.email ? 'ok' : 'warn', `Order ${order.order_no} is now "${LABELS[status]}".${mailText}`);
    res.redirect(back);
  } catch (e) { next(e); }
});

router.post('/orders/:no/tracking', (req, res) => {
  const order = orderByNo(req.params.no);
  if (!order) return notFound(res, 'That order');
  const carrier = clean(req.body.carrier, 40), tracking = clean(req.body.tracking, 60);
  run('UPDATE orders SET inbound_carrier = ?, inbound_tracking = ?, updated_at = ? WHERE id = ?', carrier, tracking, now(), order.id);
  log(req, 'order.tracking', 'order', order.order_no, [carrier, tracking].filter(Boolean).join(' ') || 'cleared');
  req.flash('ok', 'Shipping details saved.');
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

// ---- customers ----------------------------------------------------------------------------
// Accounts are optional for customers, so this is a plain list: who has an account and what they ordered.
router.get('/customers', (req, res) => {
  const q = clean(req.query.q, 80);
  let where = '1 = 1';
  const params = [];
  if (q) { where += " AND (u.email LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\')"; params.push(likeTerm(q), likeTerm(q)); }
  const { p, per, offset } = pageOf(req);
  const total = get(`SELECT COUNT(*) AS n FROM users u WHERE ${where}`, ...params).n;
  const rows = all(`SELECT u.id, u.email, u.name, u.created_at, u.last_login_at, u.totp_enabled,
      (SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id AND o.is_demo = 0) AS n_orders,
      (SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id AND o.is_demo = 0 AND o.${OPEN_SQL}) AS n_open,
      (SELECT MAX(created_at) FROM orders o WHERE o.user_id = u.id AND o.is_demo = 0) AS last_order
    FROM users u WHERE ${where} ORDER BY u.id DESC LIMIT ? OFFSET ?`, ...params, per, offset);
  res.render('admin/customers', {
    title: 'Customers', rows, f: { q }, pg: pager(req, total, p, per),
    guests: get('SELECT COUNT(*) AS n FROM orders WHERE user_id IS NULL AND is_demo = 0').n,
    guestsWithEmail: get("SELECT COUNT(DISTINCT email) AS n FROM orders WHERE user_id IS NULL AND is_demo = 0 AND email != ''").n,
  });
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

// ---- reports: uploaded files ----------------------------------------------------------------
const REPORT_DIR = path.join(config.DATA_DIR, 'uploads', 'lab-reports');
const REPORT_NAME = /^[a-f0-9]{32}\.pdf$/;
const MAX_TRACE_POINTS = 5000;

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 2, fields: 700, fieldSize: 2 * 1024 * 1024 } });
// Multer runs after the session and CSRF checks (the token travels in the query string for multipart forms). Its
// fields pass the same filter as every other form (src/util.js stringFields): strings and lists of strings only.
const withUpload = (mw) => (req, res, next) => mw(req, res, (err) => {
  if (!err) { util.stringFields(req.body); return next(); }
  const big = err.code === 'LIMIT_FILE_SIZE' || err.code === 'LIMIT_FIELD_VALUE';
  const why = err.code === 'LIMIT_FILE_SIZE' ? 'The file is larger than 10 MB.' : err.code === 'LIMIT_FIELD_VALUE' ? 'The pasted text is too large.' : 'The upload could not be read.';
  if (req.query.ajax === '1') return res.status(big ? 413 : 400).json({ ok: false, errors: [why] });
  fail(res, big ? 413 : 400, 'Upload rejected', `${why} Use the back button of the browser: your entries are still in the form.`);
});
const certUpload = withUpload(upload.fields([{ name: 'trace_file', maxCount: 1 }, { name: 'report_pdf', maxCount: 1 }]));

const draftFiles = () => new Set(certs.drafts.list().map((d) => d.report_file).filter(Boolean));
const fileInUse = (name) => !!get('SELECT 1 AS x FROM certificates WHERE lab_report_file = ?', name) || draftFiles().has(name);
function removeReportFile(name) {
  if (!REPORT_NAME.test(String(name))) return;
  try { fs.unlinkSync(path.join(REPORT_DIR, name)); } catch { /* already gone */ }
}
// Stores an uploaded instrument report under a random name. PDF only.
function storeReport(file) {
  if (!file) return {};
  const looksPdf = file.buffer.length > 8 && file.buffer.subarray(0, 5).toString('latin1') === '%PDF-';
  if (!looksPdf || !(file.mimetype === 'application/pdf' || /\.pdf$/i.test(file.originalname || ''))) return { error: 'The instrument report must be a PDF file.' };
  // Files that neither a report nor a draft points at any more are cleared after a day.
  try {
    const kept = draftFiles();
    for (const f of fs.readdirSync(REPORT_DIR)) {
      if (!REPORT_NAME.test(f) || kept.has(f)) continue;
      const full = path.join(REPORT_DIR, f);
      if (Date.now() - fs.statSync(full).mtimeMs > 86400000 && !get('SELECT 1 AS x FROM certificates WHERE lab_report_file = ?', f)) fs.unlinkSync(full);
    }
  } catch { /* housekeeping only */ }
  const name = `${crypto.randomBytes(16).toString('hex')}.pdf`;
  fs.writeFileSync(path.join(REPORT_DIR, name), file.buffer, { mode: 0o600 });
  return { name };
}
// A detached or replaced file is deleted once nothing points at it any more.
function dropReportIfUnused(name) {
  if (name && !fileInUse(name)) removeReportFile(name);
}
const reportExists = (name) => REPORT_NAME.test(String(name)) && fs.existsSync(path.join(REPORT_DIR, name));

// ---- reports: reading the editor form ---------------------------------------------------------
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
  if (!pts.length && bad === 0) { errors.push('The chromatogram file is empty.'); return []; }
  if (bad > 3) { errors.push(`The chromatogram file has ${bad} lines that are not "minutes,mAU". Only header lines may differ.`); return []; }
  if (pts.length < 20) { errors.push('The chromatogram file needs at least 20 data points (one "minutes,mAU" pair per line).'); return []; }
  pts.sort((a, b) => a[0] - b[0]);
  const last = pts[pts.length - 1][0];
  if (last <= 0 || last > 240) { errors.push('The chromatogram must cover between 0 and 240 minutes.'); return []; }
  if (Math.max(...pts.map((p) => p[1])) < 1) { errors.push('The chromatogram contains no signal above 1 mAU. Check the units of the export.'); return []; }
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
function parsePeaks(raw, errors) {
  const peaks = [];
  lines(raw).forEach((l, n) => {
    const c = cells(l);
    const rt = toNum(c[0]), area = toNum(c[1]);
    if (c.length < 2 || rt === null || area === null || rt <= 0 || area <= 0 || area > 100) return errors.push(`Peak table, line ${n + 1}: write "retention time, area %, name" with a positive time and an area between 0 and 100.`);
    peaks.push({ rt, area_pct: area, name: c.slice(2).join(', ').slice(0, 80) });
  });
  if (peaks.reduce((sum, p) => sum + p.area_pct, 0) > 100.5) errors.push('The peak areas add up to more than 100 %.');
  return peaks;
}

// ---- reports: drafts ----------------------------------------------------------------------------
// A draft is the editor form as it was last saved, one per order sample ("sample-<id>"), per correction
// ("revise-<report id>") or per stand-alone sample report ("new-<random>"). See certs.drafts for where it lives.
const FORM_LINE = { title: 120, order_no: 40, task_no: 40, client: 120, substance: 120, declared_amount: 40, sample: 200, manufacturer: 120, batch: 60, analyst: 80, analyst_role: 80, change_note: 300,
  hplc_column: 120, hplc_mobile_a: 120, hplc_mobile_b: 120, hplc_gradient: 120, hplc_flow: 10, hplc_wavelength: 10, hplc_run_min: 10 };
const FORM_PARA = { description: 600, requested: 600, comments: 1500, peaks: 6000 };
const FORM_DAYS = ['d_ordered', 'd_received', 'd_analysed', 'd_issued'];
const HPLC_DEFAULTS = certs.normaliseHplc({});
const peaksText = (peaks) => (peaks || []).map((p) => [p.rt, p.area_pct].concat(p.name ? [p.name] : []).join(', ')).join('\n');

function reserveId() {
  const prefix = setting('cert_prefix') || config.CERT_PREFIX;
  const taken = new Set(certs.drafts.list().map((d) => d.public_id));
  let id;
  do { id = util.newCertId(prefix); } while (taken.has(id) || get('SELECT 1 AS x FROM certificates WHERE public_id = ?', id));
  return id;
}
// A report (as certs hands it out) laid into the editor form.
function formFromReport(r) {
  const h = r.hplc || null, H = h || HPLC_DEFAULTS;
  return {
    title: r.title || '', order_no: r.order_no || '', task_no: r.task_no || '',
    d_ordered: r.d_ordered || '', d_received: r.d_received || '', d_analysed: r.d_analysed || '', d_issued: r.d_issued || '',
    client: r.client || certs.DEFAULT_CLIENT, substance: r.substance || '', declared_amount: r.declared_amount || '', sample: r.sample || '', manufacturer: r.manufacturer || '', batch: r.batch || '',
    description: r.description || '', requested: r.requested || '', comments: r.comments || '', analyst: r.analyst || '', analyst_role: r.analyst_role || '', change_note: '',
    rows: (r.rows || []).map((x) => ({ ...x })),
    peaks: h ? peaksText(h.peaks) : '', show_trace: !!h,
    hplc_column: H.column, hplc_mobile_a: H.mobile_a, hplc_mobile_b: H.mobile_b, hplc_gradient: H.gradient,
    hplc_flow: String(H.flow_ml_min), hplc_wavelength: String(H.wavelength_nm), hplc_run_min: h ? String(h.run_min) : '',
  };
}
const baseDraft = (key, mode, extra) => ({ v: 1, key, mode, sample_id: 0, test_id: 0, public_id: '', sample_code: '', generated: false, trace: [], trace_name: '', seed: null, report_file: '', report_name: '', email_customer: true, is_public: false, updated_at: '', updated_by: '', ...extra });

function orderDraft(sampleId) {
  const r = certs.reportDefaults(sampleId);
  if (!r) return null;
  const allow = get('SELECT o.allow_public FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE s.id = ?', sampleId);
  const brand = setting('brand_name');
  return baseDraft(draftKeyOf(sampleId), 'order', { sample_id: sampleId, public_id: reserveId(), form: formFromReport({ ...r, analyst_role: `${brand} laboratory` }), is_public: !!(allow && allow.allow_public) });
}
// Generated example values, for a stand-alone sample report. A draft that holds them is published as a sample report only.
function fillExample(draft, facts, addons) {
  const g = certs.sampleReport(facts, `example:${draft.key}`, addons);
  draft.generated = true;
  draft.form.rows = g.rows;
  draft.form.description = g.description;
  draft.form.peaks = peaksText(g.hplc.peaks);
  draft.form.show_trace = true;
  draft.form.comments = 'Example values that show what a report looks like. Not a measurement.';
  if (!draft.form.analyst) draft.form.analyst = 'Laboratory analyst';
  draft.seed = g.hplc.seed;
  draft.trace = []; draft.trace_name = '';
}
function recordDraft(test, { amount, lot, manufacturer }) {
  const brand = setting('brand_name');
  const code = `S-${util.randomChars(6)}`;                // a laboratory number in the form a real sample gets
  const facts = { substance: test.name, test: test.name, mol_weight: test.mol_weight, declared_amount: clean(amount, 40) };
  const day = today(), received = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  const draft = baseDraft(`new-${util.randomChars(10).toLowerCase()}`, 'record', {
    test_id: test.id, public_id: reserveId(), sample_code: code, is_public: true, email_customer: false,
    form: formFromReport({
      title: certs.titleFor(facts), order_no: '', task_no: code, d_ordered: '', d_received: received, d_analysed: day, d_issued: day,
      substance: test.name, declared_amount: facts.declared_amount, sample: certs.titleFor(facts), manufacturer: clean(manufacturer, 120), batch: clean(lot, 60),
      requested: `${test.name} test.`, analyst: 'Laboratory analyst', analyst_role: `${brand} laboratory`, rows: [],
    }),
  });
  fillExample(draft, facts, []);
  return draft;
}
function reviseDraft(loaded) {
  const r = certs.reportFromPayload(loaded.current.data);
  // the running number that earlier versions filled in as Task gives way to the laboratory number
  const sid = loaded.cert.sample_id;
  if (sid && r.task_no === `#${String(sid).padStart(5, '0')}`) r.task_no = certs.labNumber(sid);
  return baseDraft(`revise-${loaded.cert.public_id}`, 'revise', {
    sample_id: loaded.cert.sample_id || 0, public_id: loaded.cert.public_id, form: formFromReport(r), trace: (r.hplc && r.hplc.trace) || [], trace_name: r.hplc && r.hplc.trace ? 'trace of the current revision' : '',
    // a correction changes what the customer was told: they are emailed unless the laboratory unticks it
    seed: r.hplc ? r.hplc.seed : null, email_customer: true, is_public: !!loaded.cert.is_public,
  });
}
const editorUrl = (draft) => (draft.mode === 'order' ? `/admin/certificates/new?sample=${draft.sample_id}` : draft.mode === 'revise' ? `/admin/certificates/${draft.public_id}/revise` : `/admin/certificates/edit?key=${draft.key}`);

// Loads the records a draft points at. `fatal` means the editor cannot be shown at all.
function draftCtx(draft) {
  const out = { draft, order: null, sample: null, test: null, loaded: null, addons: [], isDemo: false, allowPublic: true, email: '', back: '/admin/certificates', revision: 1 };
  if (draft.mode === 'order') {
    out.sample = get('SELECT * FROM order_samples WHERE id = ?', draft.sample_id);
    if (!out.sample) return { fatal: 'That sample does not exist.' };
    out.order = get('SELECT * FROM orders WHERE id = ?', out.sample.order_id);
    out.back = `/admin/orders/${out.order.order_no}`;
    const existing = activeCertOf(out.sample.id);
    if (existing) return { fatal: `Sample ${out.sample.sample_code} already has report ${existing.public_id}. To change it, revise that report.`, to: `/admin/certificates/${existing.public_id}`, stale: true };
    if (!canCertify(out.order, out.sample.id)) return { fatal: `Order ${out.order.order_no} is "${LABELS[out.order.status]}". A report can be written once the sample has been received.`, to: out.back };
    out.facts = certs.sampleFromOrder(out.sample.id);
    out.sample.lab_no = out.facts.sample_code;                    // the laboratory number, given out by now
    out.addons = parseAddons(out.sample.addons);
    out.isDemo = !!draft.generated || !!out.order.is_demo;          // the example order only ever holds sample reports
    out.allowPublic = !!out.order.allow_public || out.isDemo;
    out.email = out.order.email || '';
    out.account = out.order.user_id ? get('SELECT email FROM users WHERE id = ?', out.order.user_id) : null;
  } else if (draft.mode === 'record') {
    out.test = get('SELECT * FROM tests WHERE id = ?', draft.test_id);
    if (!out.test) return { fatal: 'The test this sample report was started for no longer exists.', to: '/admin/certificates/new-sample', stale: true };
    const t = out.test;
    out.facts = { substance: t.name, test: t.name, cas: t.cas, formula: t.formula, mol_weight: t.mol_weight, declared_amount: draft.form.declared_amount, lot: '', manufacturer: '', sample_code: draft.sample_code, order_ref: '', received_on: '', analysed_on: '' };
    out.isDemo = true;                                   // a report without an order is always a sample report
  } else if (draft.mode === 'revise') {
    out.loaded = certs.loadCertificate(draft.public_id);
    if (!out.loaded) return { fatal: 'That report does not exist.', stale: true };
    out.back = `/admin/certificates/${draft.public_id}`;
    if (out.loaded.cert.status !== 'active') return { fatal: 'A revoked report cannot be revised.', to: out.back, stale: true };
    if (!out.loaded.current || !out.loaded.current.data) return { fatal: 'The current revision of this report cannot be read.', to: out.back };
    out.facts = out.loaded.current.data.sample || {};
    out.isDemo = !!out.loaded.cert.is_demo;
    out.revision = out.loaded.current.rev + 1;
    if (out.loaded.cert.sample_id) {
      out.sample = get('SELECT * FROM order_samples WHERE id = ?', out.loaded.cert.sample_id);
      out.order = out.sample ? get('SELECT * FROM orders WHERE id = ?', out.sample.order_id) : null;
      out.email = out.order ? out.order.email || '' : '';
    }
  } else return { fatal: 'Unknown draft.' };
  return out;
}
function bounce(req, res, r) {
  req.flash('err', r.fatal);
  res.redirect(r.to || '/admin/certificates');
}
function discardDraft(draft) {
  certs.drafts.remove(draft.key);
  dropReportIfUnused(draft.report_file);
}

// Writes the posted form into the draft. Only upload problems are errors here; a draft may be incomplete.
function applyBody(draft, body, files, errors) {
  const f = draft.form;
  for (const [k, n] of Object.entries(FORM_LINE)) if (typeof body[k] === 'string') f[k] = clean(body[k], n);
  for (const [k, n] of Object.entries(FORM_PARA)) if (typeof body[k] === 'string') f[k] = text(body[k], n);
  for (const k of FORM_DAYS) if (typeof body[k] === 'string') f[k] = clean(body[k], 10);
  const col = (k) => (Array.isArray(body[k]) ? body[k] : typeof body[k] === 'string' ? [body[k]] : []);
  if (body.rows_sent === '1') {
    const t = col('row_test'), m = col('row_method'), r = col('row_result'), s = col('row_spec'), o = col('row_outcome');
    const n = Math.max(t.length, m.length, r.length, s.length);
    f.rows = Array.from({ length: Math.min(n, 80) }, (_, i) => ({ test: clean(t[i], 80), method: clean(m[i], 80), result: clean(r[i], 120), specification: clean(s[i], 120), outcome: certs.OUTCOMES.includes(o[i]) ? o[i] : 'PASS' }))
      .filter((x) => x.test || x.method || x.result || x.specification).slice(0, 60);
    f.show_trace = body.show_trace === '1';
    draft.email_customer = body.email_customer === '1';
    draft.is_public = body.is_public === '1';
  }
  const traceFile = files.trace_file && files.trace_file[0];
  if (traceFile) {
    const problems = [];
    const pts = parseTrace(traceFile.buffer.toString('utf8').slice(0, 4 * 1024 * 1024), problems);
    if (problems.length) errors.push(...problems);
    else { draft.trace = pts; draft.trace_name = clean(traceFile.originalname, 80) || 'chromatogram.csv'; f.show_trace = true; }
  } else if (body.remove_trace === '1') { draft.trace = []; draft.trace_name = ''; }
  const stored = storeReport(files.report_pdf && files.report_pdf[0]);
  let replaced = '';
  if (stored.error) errors.push(stored.error);
  else if (stored.name) { replaced = draft.report_file; draft.report_file = stored.name; draft.report_name = clean(files.report_pdf[0].originalname, 80) || 'instrument report.pdf'; }
  else if (body.remove_report === '1') { replaced = draft.report_file; draft.report_file = ''; draft.report_name = ''; }
  if (draft.report_file && !reportExists(draft.report_file)) { draft.report_file = ''; draft.report_name = ''; }
  return replaced;
}

// The draft as the report certs signs. Lines of the peak table that cannot be read are reported in `errors`.
function reportOf(draft, errors = []) {
  const f = draft.form;
  let hplc = null;
  if (f.show_trace) {
    const peaks = parsePeaks(f.peaks, errors);
    hplc = certs.normaliseHplc({
      peaks, trace: draft.trace, seed: draft.seed ?? undefined,
      hplc_column: f.hplc_column, hplc_mobile_a: f.hplc_mobile_a, hplc_mobile_b: f.hplc_mobile_b, hplc_gradient: f.hplc_gradient,
      hplc_flow: toNum(f.hplc_flow), hplc_wavelength: toNum(f.hplc_wavelength), hplc_run_min: toNum(f.hplc_run_min),
    });
    if (draft.trace.length) hplc.run_min = Math.max(hplc.run_min, Math.ceil(draft.trace[draft.trace.length - 1][0]));
    if (!(hplc.run_min >= 1 && hplc.run_min <= 240)) { errors.push('The run time of the chromatogram must be between 1 and 240 minutes.'); hplc.run_min = 20; }
    if (!(hplc.wavelength_nm >= 100 && hplc.wavelength_nm <= 900)) { errors.push('The detection wavelength must be between 100 and 900 nm.'); hplc.wavelength_nm = 220; }
    if (peaks.some((p) => p.rt >= hplc.run_min)) errors.push(`A peak lies outside the run time of ${hplc.run_min} min. Correct the retention time or the run time.`);
    if (!certs.hasChromatogram(hplc)) hplc = null;
  }
  return {
    title: f.title, order_no: f.order_no, task_no: f.task_no, d_ordered: f.d_ordered, d_received: f.d_received, d_analysed: f.d_analysed, d_issued: f.d_issued,
    client: f.client, substance: f.substance, declared_amount: f.declared_amount, sample: f.sample, manufacturer: f.manufacturer, batch: f.batch,
    description: f.description, requested: f.requested, rows: f.rows, comments: f.comments, analyst: f.analyst, analyst_role: f.analyst_role, hplc,
  };
}
// The sheet a draft would become, for the preview, the check page and the draft PDF.
function draftView(ctx, { open = false } = {}) {
  const d = ctx.draft;
  const report = reportOf(d, []);
  const payload = certs.buildPayload({ publicId: d.public_id, revision: ctx.revision, prevHash: null, issuedAt: now(), isDemo: ctx.isDemo, changeNote: d.form.change_note, facts: ctx.facts, report });
  return certs.sheetView(payload, { draft: true, open });
}
function publishProblems(ctx) {
  const errors = [];
  // A draft filled with generated example values by an earlier version: a customer never receives it as a result.
  if (ctx.draft.mode === 'order' && ctx.draft.generated && !ctx.order.is_demo) errors.push('This draft holds generated example values, and a customer order only gets real results. Discard the draft at the bottom of this page and enter the measurements.');
  const report = reportOf(ctx.draft, errors);
  if (ctx.draft.form.show_trace && !report.hplc && !errors.length) errors.push('The chromatogram is switched on, but there is no chromatogram file and no peak table. Add one or switch it off.');
  return errors.concat(certs.validateReport(report, { revise: ctx.draft.mode === 'revise', note: ctx.draft.form.change_note }));
}
// Things worth a second look before signing. They do not block publishing.
function publishNotes(ctx, view) {
  const d = ctx.draft, notes = [];
  if (/@/.test(d.form.client)) notes.push('The client field contains an email address. Everything on the report is public to anyone who has the link.');
  if (view.overall === 'FAIL') notes.push(`${view.fails} result${view.fails === 1 ? ' is' : 's are'} marked FAIL, so the report as a whole is a FAIL.`);
  if (view.rows.length && view.rows.every((r) => r.outcome === 'INFO')) notes.push('No result has a PASS or FAIL outcome. The report still shows PASS as the overall result, because nothing failed.');
  if (!view.description) notes.push('There is no sample description.');
  if (ctx.isDemo) notes.push('This is published as a sample report and marked "Sample report" everywhere it appears.');
  return notes;
}

function editorView(req, res, status, ctx, errors = []) {
  const d = ctx.draft;
  res.status(status).render('admin/cert_form', {
    title: d.mode === 'revise' ? `Revise ${d.public_id}` : d.mode === 'record' ? 'New sample report' : `Report for ${ctx.sample.sample_code}`,
    d, f: d.form, errors, report: draftView(ctx, { open: true }), presets: certs.PRESETS, outcomes: certs.OUTCOMES, problems: publishProblems(ctx),
    presetsJson: JSON.stringify(Object.fromEntries(Object.entries(certs.PRESETS).map(([k, p]) => [k, p.rows.map((r) => [r.test, r.method, r.result, r.specification, r.outcome])]))).replace(/</g, '\\u003c'),
    order: ctx.order, sample: ctx.sample, test: ctx.test, cert: ctx.loaded ? ctx.loaded.cert : null, revision: ctx.revision, isDemo: ctx.isDemo, back: ctx.back,
    addons: ctx.addons, allowPublic: ctx.allowPublic, email: ctx.email, account: ctx.account || null,
    hasReport: d.report_file ? reportExists(d.report_file) : false, saved: !!certs.drafts.load(d.key), editorUrl: editorUrl(d),
    receivedAt: ctx.order ? (get("SELECT at FROM order_events WHERE order_id = ? AND status = 'received' ORDER BY id DESC LIMIT 1", ctx.order.id) || {}).at || '' : '',
    sampleIndex: ctx.sample ? get('SELECT COUNT(*) AS n FROM order_samples WHERE order_id = ? AND id <= ?', ctx.sample.order_id, ctx.sample.id).n : 0,
    sampleCount: ctx.sample ? get('SELECT COUNT(*) AS n FROM order_samples WHERE order_id = ?', ctx.sample.order_id).n : 0,
  });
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
    where += ` AND (c.public_id LIKE ? ESCAPE '\\' OR o.order_no LIKE ? ESCAPE '\\' OR json_extract(r.payload, '$.sample.substance') LIKE ? ESCAPE '\\' OR json_extract(r.payload, '$.title') LIKE ? ESCAPE '\\'
      OR json_extract(r.payload, '$.sample.sample_code') LIKE ? ESCAPE '\\' OR json_extract(r.payload, '$.sample.order_ref') LIKE ? ESCAPE '\\')`;
    const l = likeTerm(q); params.push(l, l, l, l, l, l);
  }
  const from = `FROM certificates c
    LEFT JOIN cert_revisions r ON r.certificate_id = c.id AND r.rev = (SELECT MAX(rev) FROM cert_revisions WHERE certificate_id = c.id)
    LEFT JOIN order_samples s ON s.id = c.sample_id LEFT JOIN orders o ON o.id = s.order_id WHERE ${where}`;
  const total = get(`SELECT COUNT(*) AS n ${from}`, ...params).n;
  const rows = all(`SELECT c.public_id, c.status, c.is_demo, c.is_public, c.created_at, r.rev AS revs,
      COALESCE(o.order_no, json_extract(r.payload, '$.sample.order_ref'), '') AS order_no, COALESCE(o.order_no, '') AS order_link,
      COALESCE(json_extract(r.payload, '$.title'), json_extract(r.payload, '$.sample.substance'), '') AS title, COALESCE(json_extract(r.payload, '$.sample.sample_code'), '') AS sample_code,
      COALESCE(json_extract(r.payload, '$.summary.overall'), CASE json_extract(r.payload, '$.verdict') WHEN 'CONFIRMED' THEN 'PASS' WHEN 'NOT CONFIRMED' THEN 'FAIL' ELSE '' END) AS overall,
      COALESCE(json_extract(r.payload, '$.summary.purity'), '') AS purity
    ${from} ORDER BY c.created_at DESC, c.id DESC LIMIT ? OFFSET ?`, ...params, per, offset);
  return { rows, total, f: { q, type, status } };
}

// ---- reports: routes --------------------------------------------------------------------------
router.get('/certificates', (req, res) => {
  const { p, per, offset } = pageOf(req);
  const { rows, total, f } = certList(req.query, per, offset);
  const drafts = certs.drafts.list();
  const drafted = new Set(drafts.filter((d) => d.mode === 'order').map((d) => d.sample_id));
  const waiting = all(`SELECT s.id, s.sample_code, s.lab_no, s.test_name, s.declared_amount, o.order_no, o.status FROM order_samples s JOIN orders o ON o.id = s.order_id
    WHERE o.status IN ('received','in_analysis','analysis_complete','certificate_issued') AND NOT EXISTS (SELECT 1 FROM certificates c WHERE c.sample_id = s.id AND c.status = 'active') ORDER BY o.id, s.id`)
    .map((s) => ({ ...s, lab_no: s.lab_no || orders.labNumber(s.id), hasDraft: drafted.has(s.id) }));
  res.render('admin/certificates', {
    title: 'Reports', rows, f, waiting, pg: pager(req, total, p, per), demo: get('SELECT COUNT(*) AS n FROM certificates WHERE is_demo = 1').n, exampleNo: orders.exampleOrderNo(),
    drafts: drafts.filter((d) => d.mode !== 'order').map((d) => ({ key: d.key, mode: d.mode, title: d.form.title, public_id: d.public_id, updated_at: d.updated_at, href: editorUrl(d) })),
  });
});

router.get('/certificates/new-sample', (req, res) => {
  res.render('admin/cert_sample_new', { title: 'New sample report', tests: all('SELECT t.id, t.name, t.mol_weight, c.name AS category FROM tests t LEFT JOIN categories c ON c.id = t.category_id ORDER BY c.sort, t.sort, t.id') });
});

// Errors of a non-ajax save travel to the editor in the session (POST, redirect, GET), so a reload never posts again.
function savedErrors(req, ctx) {
  const e = req.session.editorErrors;
  if (!e || typeof e !== 'object') return [];
  delete req.session.editorErrors;
  if (e.key !== ctx.draft.key) return [];
  return e.problems ? publishProblems(ctx) : Array.isArray(e.errors) ? e.errors.map(String) : [];
}

// The editor for an order sample (?sample=ID). Showing it changes nothing: the draft, and with it the report number,
// is started by the "Write report" button, a POST below. Without a draft the page offers that button.
router.get('/certificates/new', (req, res, next) => {
  try {
    const sampleId = int(req.query.sample, 0);
    if (!sampleId) return res.redirect('/admin/certificates/new-sample');
    const draft = certs.drafts.load(draftKeyOf(sampleId)) || orderDraft(sampleId);
    if (!draft) return bounce(req, res, { fatal: 'That sample does not exist.' });
    const ctx = draftCtx(draft);
    if (ctx.fatal) return bounce(req, res, ctx);
    if (!certs.drafts.load(draft.key)) return res.render('admin/cert_start', { title: `Report for ${ctx.sample.sample_code}`, order: ctx.order, sample: ctx.sample, isDemo: ctx.isDemo });
    editorView(req, res, 200, ctx, savedErrors(req, ctx));
  } catch (e) { next(e); }
});

// Starts a report: for an order sample (sample=ID), or a stand-alone sample report from a test of the catalog (test=ID).
router.post('/certificates/new', (req, res, next) => {
  try {
    const sampleId = int(req.body.sample, 0);
    if (sampleId) {
      let draft = certs.drafts.load(draftKeyOf(sampleId));
      const fresh = !draft;
      if (fresh) draft = orderDraft(sampleId);
      if (!draft) return bounce(req, res, { fatal: 'That sample does not exist.' });
      const ctx = draftCtx(draft);
      if (ctx.fatal) { if (ctx.stale && !fresh) discardDraft(draft); return bounce(req, res, ctx); }
      if (fresh) {
        draft.updated_at = now(); draft.updated_by = req.admin.email;
        certs.drafts.save(draft.key, draft);
      }
      return res.redirect(303, editorUrl(draft));
    }
    const test = get('SELECT * FROM tests WHERE id = ?', int(req.body.test, 0));
    if (!test) return res.redirect(303, '/admin/certificates/new-sample');
    const draft = recordDraft(test, { amount: req.body.amount, lot: req.body.lot, manufacturer: req.body.manufacturer });
    draft.updated_at = now(); draft.updated_by = req.admin.email;
    certs.drafts.save(draft.key, draft);
    res.redirect(303, editorUrl(draft));
  } catch (e) { next(e); }
});

router.get('/certificates/edit', (req, res, next) => {
  try {
    const draft = certs.drafts.load(String(req.query.key || ''));
    if (!draft) return bounce(req, res, { fatal: 'That draft no longer exists. It was published or discarded.' });
    if (draft.mode !== 'record') return res.redirect(editorUrl(draft));
    const ctx = draftCtx(draft);
    if (ctx.fatal) return bounce(req, res, ctx);
    editorView(req, res, 200, ctx, savedErrors(req, ctx));
  } catch (e) { next(e); }
});

router.get('/certificates/:id/revise', (req, res, next) => {
  try {
    const loaded = certs.loadCertificate(String(req.params.id).toUpperCase());
    if (!loaded) return notFound(res, 'That report');
    if (!loaded.current || !loaded.current.data) return bounce(req, res, { fatal: 'The current revision of this report cannot be read.', to: `/admin/certificates/${loaded.cert.public_id}` });
    const draft = certs.drafts.load(`revise-${loaded.cert.public_id}`) || reviseDraft(loaded);
    const ctx = draftCtx(draft);
    if (ctx.fatal) return bounce(req, res, ctx);
    editorView(req, res, 200, ctx, savedErrors(req, ctx));
  } catch (e) { next(e); }
});

// Finds the draft a form belongs to; a correction or an order report that was not saved yet is started here.
function draftForKey(key) {
  const stored = certs.drafts.load(key);
  if (stored) return stored;
  const rev = /^revise-([A-Z0-9-]+)$/.exec(key);
  if (rev) { const loaded = certs.loadCertificate(rev[1]); return loaded && loaded.current && loaded.current.data ? reviseDraft(loaded) : null; }
  const smp = /^sample-(\d+)$/.exec(key);
  return smp ? orderDraft(int(smp[1])) : null;
}

// Saves the editor. Nothing is signed here: "publish" only checks the draft and leads to the check page.
router.post('/certificates/save', certUpload, (req, res, next) => {
  try {
    const ajax = req.query.ajax === '1';
    const key = String(req.body.key || '');
    const draft = certs.drafts.valid(key) ? draftForKey(key) : null;
    if (!draft) return ajax ? res.status(404).json({ ok: false, errors: ['This draft no longer exists.'] }) : bounce(req, res, { fatal: 'That draft no longer exists. It was published or discarded.' });
    const ctx = draftCtx(draft);
    if (ctx.fatal) { if (ctx.stale) discardDraft(draft); return ajax ? res.status(409).json({ ok: false, errors: [ctx.fatal] }) : bounce(req, res, ctx); }
    const action = typeof req.body.preset === 'string' && req.body.preset ? 'preset' : ['draft', 'publish', 'pdf', 'addrow'].includes(req.body.action) ? req.body.action : 'draft';
    const errors = [];
    const replaced = applyBody(draft, req.body, req.files || {}, errors);
    if (action === 'preset' && certs.PRESETS[req.body.preset]) draft.form.rows.push(...certs.PRESETS[req.body.preset].rows.map((r) => ({ ...r })));
    if (action === 'addrow') draft.form.rows.push({ test: '', method: '', result: '', specification: '', outcome: 'PASS' });
    if (!ctx.allowPublic) draft.is_public = false;
    draft.updated_at = now(); draft.updated_by = req.admin.email;
    certs.drafts.save(key, draft);
    if (replaced) dropReportIfUnused(replaced);
    if (ajax) return res.json({ ok: !errors.length, errors, saved_at: draft.updated_at });
    // The editor is shown again with the reasons, after a redirect (the draft itself was saved).
    if (errors.length) { req.session.editorErrors = { key, errors: errors.slice(0, 8) }; return res.redirect(303, editorUrl(draft)); }
    if (action === 'pdf') return res.redirect(303, `/admin/certificates/draft.pdf?key=${encodeURIComponent(key)}`);
    if (action === 'publish') {
      if (publishProblems(ctx).length) { req.session.editorErrors = { key, problems: true }; return res.redirect(303, editorUrl(draft)); }
      return res.redirect(303, `/admin/certificates/confirm?key=${encodeURIComponent(key)}`);
    }
    req.flash('ok', 'Draft saved.');
    res.redirect(303, editorUrl(draft) + (action === 'addrow' || action === 'preset' ? '#results' : ''));
  } catch (e) { next(e); }
});

router.get('/certificates/draft.pdf', (req, res, next) => {
  try {
    const key = String(req.query.key || '');
    const draft = certs.drafts.valid(key) ? draftForKey(key) : null;      // a correction that was not saved yet still previews
    if (!draft) return notFound(res, 'That draft');
    const ctx = draftCtx(draft);
    if (ctx.fatal) return bounce(req, res, ctx);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${draft.public_id || 'report'}-draft.pdf"`);
    reportPdf(draftView(ctx)).pipe(res);
  } catch (e) { next(e); }
});

// The second step of publishing: the finished sheet and what will happen, on a page of its own.
router.get('/certificates/confirm', (req, res, next) => {
  try {
    const draft = certs.drafts.load(String(req.query.key || ''));
    if (!draft) return bounce(req, res, { fatal: 'That draft no longer exists. It was published or discarded.' });
    const ctx = draftCtx(draft);
    if (ctx.fatal) return bounce(req, res, ctx);
    const problems = publishProblems(ctx);
    if (problems.length) { req.flash('err', `The report is not ready to publish: ${problems[0]}`); return res.redirect(editorUrl(draft)); }
    const view = draftView(ctx, { open: true });
    const others = ctx.order ? get(`SELECT COUNT(*) AS n FROM order_samples s WHERE s.order_id = ? AND s.id != ? AND NOT EXISTS (SELECT 1 FROM certificates c WHERE c.sample_id = s.id AND c.status = 'active')`, ctx.order.id, ctx.sample.id).n : 0;
    res.render('admin/cert_confirm', {
      title: draft.mode === 'revise' ? `Publish revision ${ctx.revision} of ${draft.public_id}` : `Publish ${draft.public_id}`,
      d: draft, report: view, notes: publishNotes(ctx, view), stamp: certs.drafts.stamp(draft.key), editorUrl: editorUrl(draft),
      order: ctx.order, sample: ctx.sample, isDemo: ctx.isDemo, revision: ctx.revision, email: ctx.email, others,
      willEmail: !!ctx.email && draft.email_customer, willList: draft.mode === 'revise' ? null : !!draft.is_public && ctx.allowPublic,
      // a correction without a new file keeps the instrument report the published report has
      hasReport: draft.report_file ? reportExists(draft.report_file) : draft.mode === 'revise' && reportExists(ctx.loaded.cert.lab_report_file),
      keepsReport: !draft.report_file && draft.mode === 'revise',
    });
  } catch (e) { next(e); }
});

// Signs and stores. Only this route creates a report or a revision, and only from the draft the check page showed.
router.post('/certificates/issue', async (req, res, next) => {
  try {
    const key = String(req.body.key || '');
    const draft = certs.drafts.load(key);
    if (!draft) return bounce(req, res, { fatal: 'That draft no longer exists. It may already have been published.' });
    const ctx = draftCtx(draft);
    if (ctx.fatal) { if (ctx.stale) discardDraft(draft); return bounce(req, res, ctx); }
    if (!safeEqual(String(req.body.stamp || ''), certs.drafts.stamp(key))) {
      req.flash('warn', 'The draft was changed after this page was opened. Check it once more.');
      return res.redirect(`/admin/certificates/confirm?key=${encodeURIComponent(key)}`);
    }
    if (publishProblems(ctx).length) { req.session.editorErrors = { key, problems: true }; return res.redirect(303, editorUrl(draft)); }
    const report = reportOf(draft, []);
    const send = draft.email_customer && !!ctx.email;
    let mailed = null;

    if (draft.mode === 'revise') {
      const id = draft.public_id;
      const rev = certs.reviseCertificate({ publicId: id, report, note: draft.form.change_note });
      if (draft.report_file) {
        const previous = ctx.loaded.cert.lab_report_file;
        run('UPDATE certificates SET lab_report_file = ? WHERE public_id = ?', draft.report_file, id);
        certs.drafts.remove(key);
        if (previous !== draft.report_file) dropReportIfUnused(previous);
      } else certs.drafts.remove(key);
      log(req, 'certificate.revise', 'certificate', id, `Revision ${rev}: ${draft.form.change_note}${draft.report_file ? ' (instrument report replaced)' : ''}`);
      if (send) mailed = await mail.sendReportEmail(ctx.order.id, id, { revised: true, note: draft.form.change_note });
      const told = mailed ? mailNote(mailed) : !ctx.order ? '' : ctx.email ? ' The customer was not emailed; the correction is listed on their order page.' : ' The order has no email address, so nobody was emailed; the correction is listed on the order page.';
      req.flash('ok', `Revision ${rev} of ${id} is signed and published.${told}`);
      return res.redirect(`/admin/certificates/${id}`);
    }

    const isPublic = !!draft.is_public && ctx.allowPublic;
    const id = draft.mode === 'order'
      ? certs.issueCertificate({ sampleId: ctx.sample.id, report, isDemo: ctx.isDemo, isPublic, publicId: draft.public_id })
      : certs.issueCertificate({ sample: ctx.facts, report, isDemo: true, isPublic, publicId: draft.public_id });
    if (draft.report_file) run('UPDATE certificates SET lab_report_file = ? WHERE public_id = ?', draft.report_file, id);
    certs.drafts.remove(key);
    if (report.analyst) setSetting('report_released_by', clean(report.analyst, 80));       // offered again in the next report
    const issued = certs.loadCertificate(id);
    log(req, 'certificate.issue', 'certificate', id, `${issued.current.data.title}, ${ctx.facts.sample_code}, ${issued.current.data.summary.overall}${ctx.isDemo ? ', SAMPLE REPORT' : ''}${isPublic ? ', listed publicly' : ''}`);

    let completed = false;
    if (draft.mode === 'order') {
      const order = get('SELECT * FROM orders WHERE id = ?', ctx.order.id);
      if (allCertified(order.id) && order.status !== 'certificate_issued' && orders.allowed(order.status).includes('certificate_issued')) {
        // Every sample has its report: the order is complete, and the customer gets one message with all of them.
        await orders.setStatus(order.id, 'certificate_issued', { actor: req.admin.email, ip: req.ip, note: 'All reports published', notify: send });
        completed = true;
        if (send) mailed = get("SELECT status, error FROM emails WHERE order_id = ? AND kind = 'certificate_issued' ORDER BY id DESC LIMIT 1", order.id) || null;
      } else if (send) mailed = await mail.sendReportEmail(order.id, id);
    }
    req.flash('ok', `${ctx.isDemo ? 'Sample report' : 'Report'} ${id} is signed and published.${completed ? ` Order ${ctx.order.order_no} is complete.` : ''}${mailed ? mailNote(mailed) : draft.mode === 'order' && !ctx.email ? ' The order has no email address, so nobody was emailed.' : ''}`);
    res.redirect(`/admin/certificates/${id}`);
  } catch (e) { next(e); }
});
const mailNote = (r) => (r.status === 'sent' ? ' The customer was emailed.' : r.status === 'stored' ? ' The email was stored in the outbox only, because SMTP is not configured.' : ` The email could not be delivered (${r.error || 'unknown error'}); it is in the outbox.`);

router.post('/certificates/discard', (req, res) => {
  const draft = certs.drafts.load(String(req.body.key || ''));
  if (!draft) return res.redirect('/admin/certificates');
  const ctx = draftCtx(draft);
  discardDraft(draft);
  log(req, 'certificate.draft_discarded', 'draft', draft.key, `${draft.form && draft.form.title ? `${draft.form.title}, ` : ''}reserved number ${draft.public_id}`);
  req.flash('ok', 'The draft was discarded.');
  res.redirect(localPath(req.body.back, ctx.fatal ? '/admin/certificates' : ctx.back));
});

router.get('/certificates/:id', (req, res) => {
  const id = String(req.params.id).toUpperCase();
  const loaded = certs.loadCertificate(id);
  if (!loaded) return notFound(res, 'That report');
  const cur = loaded.current;
  const sample = loaded.cert.sample_id ? get('SELECT s.*, o.order_no, o.status AS order_status, o.allow_public, o.email FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE s.id = ?', loaded.cert.sample_id) : null;
  if (sample) sample.revoked = sample.order_status === 'certificate_issued' && revokedOpen(sample.order_id);
  // a revoked report of an order sample leads on to its replacement: the one published since, or the editor for it
  let replacement = null;
  if (sample && loaded.cert.status === 'revoked') {
    const active = activeCertOf(sample.id);
    replacement = active ? { id: active.public_id } : canCertify({ status: sample.order_status }, sample.id) ? { sampleId: sample.id, hasDraft: !!certs.drafts.load(draftKeyOf(sample.id)) } : null;
  }
  res.render('admin/cert_detail', {
    replacement, revokeReason: certs.sentence(loaded.cert.revoke_reason),
    title: id, cert: loaded.cert, revisions: loaded.revisions.slice().reverse(), cur, data: cur ? cur.data : null,
    report: cur && cur.data ? certs.sheetView(cur.data, { cert: loaded.cert, rev: cur, latest: cur.rev, open: true }) : null,
    chainValid: loaded.chainValid, sample, keyId: certs.keyId,
    hasReport: !!loaded.cert.lab_report_file && fs.existsSync(path.join(REPORT_DIR, path.basename(loaded.cert.lab_report_file))),
    hasDraft: !!certs.drafts.load(`revise-${id}`),
    lookups: get('SELECT COUNT(*) AS n FROM verify_log WHERE public_id = ? AND found = 1', id).n,
  });
});

router.post('/certificates/:id/public', (req, res) => {
  const cert = get('SELECT * FROM certificates WHERE public_id = ?', String(req.params.id).toUpperCase());
  if (!cert) return notFound(res, 'That report');
  const flag = req.body.is_public === '1';
  // A customer's report is listed only when the customer allowed it at checkout or on the order page.
  const order = cert.sample_id && !cert.is_demo ? get('SELECT o.allow_public FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE s.id = ?', cert.sample_id) : null;
  if (flag && order && !order.allow_public) {
    req.flash('err', 'The customer did not allow public listing, so this report cannot be listed.');
    return res.redirect(`/admin/certificates/${cert.public_id}`);
  }
  certs.setPublic(cert.public_id, flag, req.admin.email, req.ip);
  req.flash('ok', flag ? 'The report is now listed in the public results.' : 'The report is no longer listed. It can still be verified by anyone who has the Report ID.');
  res.redirect(`/admin/certificates/${cert.public_id}`);
});

// The customer of the order is told about a revocation, as about every change that matters to them.
async function revokedMail(cert, reason) {
  const order = cert.sample_id ? get('SELECT o.id, o.email FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE s.id = ?', cert.sample_id) : null;
  if (!order) return '';
  if (!order.email) return ' The order has no email address, so nobody was emailed.';
  const mailed = await mail.sendRevokedEmail(order.id, cert.public_id, reason);
  return mailed ? mailNote(mailed) : ' No email was created.';
}
router.post('/certificates/:id/revoke', (req, res, next) => {
  const cert = get('SELECT * FROM certificates WHERE public_id = ?', String(req.params.id).toUpperCase());
  if (!cert) return notFound(res, 'That report');
  const back = `/admin/certificates/${cert.public_id}`;
  const reason = clean(req.body.reason, 500);
  if (cert.status !== 'active') { req.flash('err', 'This report is already revoked.'); return res.redirect(back); }
  if (reason.length < 5) { req.flash('err', 'Give the reason for the revocation. It is shown publicly on the report.'); return res.redirect(back); }
  certs.revokeCertificate(cert.public_id, reason);
  certs.drafts.remove(`revise-${cert.public_id}`);
  log(req, 'certificate.revoke', 'certificate', cert.public_id, reason);
  revokedMail(cert, reason).then((mailText) => {
    req.flash('ok', `Report ${cert.public_id} is revoked. The public page now shows the revocation and its reason.${mailText}`);
    res.redirect(back);
  }, next);
});

router.post('/certificates/:id/report', withUpload(upload.single('report_pdf')), (req, res, next) => {
  try {
    const cert = get('SELECT * FROM certificates WHERE public_id = ?', String(req.params.id).toUpperCase());
    if (!cert) return notFound(res, 'That report');
    const back = `/admin/certificates/${cert.public_id}`;
    // a withdrawn report is kept as it was when it was revoked, its instrument report included
    if (cert.status !== 'active') { req.flash('err', 'This report is revoked, so its instrument report can no longer be changed.'); return res.redirect(back); }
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
    { key: 'cert_prefix', label: 'Report ID prefix', max: 3, required: true, hint: '1 to 3 letters. Used for reports published from now on; existing Report IDs keep theirs.' },
  ] },
  { id: 'company', title: 'Company', note: 'Shown in the footer, on the legal pages and on every report and email.', fields: [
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
    { key: 'mail_from', label: 'From', max: 200, hint: 'For example: Vialidated <results@example.com>' },
  ] },
];
const SETTING_FIELDS = SETTING_GROUPS.flatMap((g) => g.fields).filter((f) => f.key);
{
  const covered = new Set(SETTING_FIELDS.map((f) => f.key).concat(['wallets_are_placeholders']));
  const missing = Object.keys(DEFAULTS).filter((k) => !covered.has(k));
  if (missing.length) console.warn(`[admin] settings without a form field: ${missing.join(', ')}`);
}

// fieldErrors: the message for each field that was not accepted, shown next to it (the banner lists them all).
function settingsView(res, status, values, errors, fieldErrors = {}) {
  const stored = {};
  for (const k of SECRET_KEYS) stored[k] = setting(k) !== '';
  const env = {};
  for (const f of SETTING_FIELDS) env[f.key] = !!config.ENV_SETTINGS[f.key] && !get("SELECT 1 AS x FROM settings WHERE key = ? AND value != ''", f.key);
  res.status(status).render('admin/settings', { title: 'Settings', groups: SETTING_GROUPS, v: values, stored, env, errors, fieldErrors, firstBad: SETTING_FIELDS.map((f) => f.key).find((k) => fieldErrors[k]) || '', methodCount: (() => { const m = payments.methods(); return m.crypto.length + (m.card ? 1 : 0) + (m.bank ? 1 : 0); })(), lastTest: get("SELECT id, to_addr, status, error, created_at FROM emails WHERE kind = 'test' ORDER BY id DESC LIMIT 1") });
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
    const fieldErrors = {};
    const bad = (key, message) => { errors.push(message); if (!fieldErrors[key]) fieldErrors[key] = message; };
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
      if (f.required && v === '') bad(f.key, `${f.label} cannot be empty.`);
      if (f.type === 'number' && (!/^\d+$/.test(v) || Number(v) < f.min || Number(v) > f.max)) bad(f.key, `${f.label} must be a whole number between ${f.min} and ${f.max}.`);
      if (f.type === 'email' && v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) bad(f.key, `${f.label} is not a valid email address.`);
      if (f.wallet && /\s/.test(v)) bad(f.key, `${f.label} must not contain spaces.`);
    }
    next_.cert_prefix = next_.cert_prefix.toUpperCase();
    if (next_.cert_prefix && !/^[A-Z]{1,3}$/.test(next_.cert_prefix)) bad('cert_prefix', 'The Report ID prefix must be 1 to 3 letters.');
    if (next_.btc_usd_rate && !(Number(next_.btc_usd_rate.replace(',', '.')) > 0)) bad('btc_usd_rate', 'The BTC/USD rate must be a positive number, or empty.');
    else if (next_.btc_usd_rate) next_.btc_usd_rate = String(Number(next_.btc_usd_rate.replace(',', '.')));
    if (errors.length) return settingsView(res, 422, publicValues({ ...cur, ...next_ }), errors, fieldErrors);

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
  const step = util.totpMatch(a.totp_secret, req.body.code, a.totp_last_step);
  if (!step) {
    countFail(req.ip);
    return securityView(req, res, 422, ['That code is not valid. Check the clock of the phone and enter the current 6-digit code.']);
  }
  run('UPDATE admin SET totp_enabled = 1, totp_last_step = ? WHERE id = 1', step);
  req.session.adm.v = stamp(adminRow());                 // this session stays valid, every other one ends
  log(req, 'admin.totp_enabled', 'admin', '1');
  req.flash('ok', 'Two-factor sign-in is on. The next sign-in asks for a code. Any other session was signed out.');
  res.redirect('/admin/security');
});
router.post('/security/totp/disable', (req, res) => {
  if (!req.admin.totp_enabled) return res.redirect('/admin/security');
  if (!passwordOk(req, res)) return;
  run("UPDATE admin SET totp_enabled = 0, totp_secret = '' WHERE id = 1");
  req.session.adm.v = stamp(adminRow());                 // this session stays valid, every other one ends
  log(req, 'admin.totp_disabled', 'admin', '1');
  req.flash('warn', 'Two-factor sign-in is off. The account is protected by the password only.');
  res.redirect('/admin/security');
});

router.use((req, res) => notFound(res, 'That page'));

module.exports = router;
