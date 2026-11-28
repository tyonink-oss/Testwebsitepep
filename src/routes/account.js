'use strict';
// Customer accounts: sign up, sign in (with an optional second step), password reset, email confirmation
// and the account area. Accounts are optional; nothing here is needed to order or to follow an order.
const express = require('express');
const router = express.Router();
const { settings } = require('../db');
const accounts = require('../accounts');
const { normalizeOrderNo } = require('../orders');
const qr = require('../qr');
const { rateLimiter } = require('../util');
// The per-connection limit on order IDs that match no order, shared with /order/<ID> and /track (src/routes/checkout.js).
const { orderMisses } = require('./checkout');

const MIN = 60 * 1000;
// Per connection (IP) unless noted. Sign-in counts failures only; sign-up and reset requests count every attempt.
const signinFails = accounts.limiter(8, 10 * MIN);
const addressFails = accounts.limiter(20, 15 * MIN);       // per email address, whatever the connection
const signupTries = accounts.limiter(6, 60 * MIN);
const forgotTries = accounts.limiter(5, 15 * MIN);
const resetMails = accounts.limiter(3, 60 * MIN);          // per email address: nobody's inbox gets flooded
const codeFails = accounts.limiter(5, 10 * MIN);           // per account: second-step codes
const passwordFails = accounts.limiter(8, 10 * MIN);       // per account: "current password" on sensitive changes
const attachFails = accounts.limiter(10, 10 * MIN);
const verifyMails = accounts.limiter(3, 60 * MIN);         // per account
const resetPosts = rateLimiter(30, 10 * MIN);

const TOO_MANY = 'Too many attempts from this connection. Wait a few minutes and try again.';
const TOO_MANY_LOOKUPS = 'Too many order lookups from this connection. Wait a few minutes and try again.';
// The per-address and per-account limits say what they are: someone else's failures can cause them.
const ADDRESS_PAUSED = 'Sign-in for this address is paused for a few minutes after many failed attempts. You can reset your password to continue now.';
const ACCOUNT_PAUSED = 'Too many attempts for this account. Wait a few minutes and try again.';
const BAD_LOGIN = 'Email or password not accepted.';
const BAD_PASSWORD = 'The current password was not accepted.';
const NOT_CREATED = 'An account could not be created with these details. If you already have one, sign in or reset your password.';
const PENDING_MS = 10 * MIN;

// ---- session -------------------------------------------------------------------------------
function signOut(req) {
  delete req.session.uid; delete req.session.uv; delete req.session.p2;
  req.user = null; req.account = null;
}
// uid is set only here, after every check has passed. The session moves to a new ID at this point.
function signIn(req, user) {
  req.regenerateSession();
  delete req.session.p2;
  req.session.uid = user.id;
  req.session.uv = accounts.stamp(user);
  accounts.touchLogin(user);
}
// A session is tied to the password it was created with: after a change or reset, older sessions end here.
router.use((req, res, next) => {
  req.account = null;
  if (req.user) {
    const row = accounts.byId(req.user.id);
    if (row && req.session.uv === accounts.stamp(row)) req.account = row;
    else { signOut(req); res.locals.user = null; }
  }
  next();
});
const noStore = (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

// ---- sign in / create account ----------------------------------------------------------------
// next (a path on this site) and order (an order ID to add to the account) travel through the forms.
function carry(src) {
  const order = normalizeOrderNo(src.order);
  return { next: accounts.localPath(src.next), order };
}
const carryQuery = (c) => {
  const q = new URLSearchParams();
  if (c.next) q.set('next', c.next);
  if (c.order) q.set('order', c.order);
  const s = q.toString();
  return s ? `?${s}` : '';
};
// The note about the order that travels with the form says only what will happen to it. Looking its ID up counts
// against the same limit as /track and /order/<ID>, so the page tells no more about which IDs exist than they do.
function orderNote(req, no, mode) {
  if (!no) return null;
  const misses = require('./checkout').orderMisses;
  const r = misses.blocked(req.ip) ? { code: 'unchecked', orderNo: no } : accounts.attachOutlook(no);
  if (r.code === 'notfound') misses.hit(req.ip);
  const { ok, text } = accounts.outlookMessage(r, mode);
  const i = text.indexOf(no);
  return { ok, pre: text.slice(0, i), no, post: text.slice(i + no.length) };
}
function authPage(req, res, mode, data = {}, status = 200) {
  const c = data.carry || carry(req.query);
  res.status(status).render('account/auth', {
    title: mode === 'signup' ? 'Create account' : 'Sign in', noindex: true, mainClass: 'inner', bodyClass: 'authp',
    mode, carry: c, carryQuery: carryQuery(c), form: {}, errors: {}, minPassword: accounts.PASSWORD_MIN, orderNote: orderNote(req, c.order, mode), ...data,
  });
}
function finish(req, res, user, c) {
  signIn(req, user);
  accounts.claimOrdersByEmail(user);
  if (c.order) {
    // the sign-in goes ahead; the order is looked up only within the connection's limit on unknown order IDs
    const r = orderMisses.blocked(req.ip) ? { ok: false, code: 'paused', orderNo: c.order } : accounts.attachOrder(user, c.order);
    if (r.code === 'notfound') orderMisses.hit(req.ip);
    if (r.code === 'attached') req.flash('ok', `Order ${r.orderNo} was added to your account.`);
    else if (!r.ok && r.code !== 'invalid') {
      const prev = req.session.flash;                      // after sign-up: keep "Your account is ready" in front
      const text = r.code === 'paused' ? `Order ${r.orderNo} was not added: there were too many order lookups from this connection. Wait a few minutes, then add it under Orders.` : accounts.attachMessage(r);
      req.flash(prev ? prev.type : 'error', `${prev ? `${prev.text} ` : ''}${text}`);
    }
  }
  res.redirect(303, c.next || '/account');
}
// Password accepted: either done, or on to the second step. The session gets no uid before the code is checked.
function passwordAccepted(req, res, user, c) {
  if (!user.totp_enabled) return finish(req, res, user, c);
  req.session.p2 = { u: user.id, v: accounts.stamp(user), x: Date.now() + PENDING_MS, n: c.next, o: c.order };
  res.redirect(303, '/signin/code');
}

router.get(['/signin', '/signup'], noStore, (req, res) => {
  if (req.account) {
    const c = carry(req.query);
    return res.redirect(c.order ? `/account/orders?order=${c.order}` : (c.next || '/account'));
  }
  authPage(req, res, req.path === '/signup' ? 'signup' : 'signin');
});

router.post('/signin', noStore, (req, res) => {
  if (req.account) return res.redirect('/account');
  const c = carry(req.body);
  const email = accounts.normEmail(req.body.email);
  delete req.session.p2;                                   // a new attempt drops a half-finished earlier one
  const view = (status, error) => authPage(req, res, 'signin', { carry: c, form: { email }, error }, status);
  if (signinFails.blocked(req.ip)) return view(429, TOO_MANY);
  if (addressFails.blocked(email)) return view(429, ADDRESS_PAUSED);
  const user = accounts.authenticate(email, String(req.body.password || ''));
  if (!user) {
    signinFails.hit(req.ip); if (email) addressFails.hit(email);
    return view(401, BAD_LOGIN);
  }
  passwordAccepted(req, res, user, c);
});

router.post('/signup', noStore, (req, res) => {
  if (req.account) return res.redirect('/account');
  const c = carry(req.body);
  const form = { email: accounts.normEmail(req.body.email), name: accounts.cleanName(req.body.name) };
  const password = String(req.body.password || '');
  const view = (status, extra) => authPage(req, res, 'signup', { carry: c, form, ...extra }, status);
  const errors = {};
  if (!accounts.validEmail(form.email)) errors.email = 'Enter a valid email address.';
  const pw = accounts.passwordProblem(password);
  if (pw) errors.password = pw;
  if (Object.keys(errors).length) return view(422, { errors });
  if (signupTries.blocked(req.ip)) return view(429, { error: TOO_MANY });
  if (addressFails.blocked(form.email)) return view(429, { error: ADDRESS_PAUSED });
  signupTries.hit(req.ip);
  // An address that is already registered gets a neutral answer (and costs the same time as a new one).
  // The one exception is the owner coming back with the right password: they are simply signed in.
  if (accounts.byEmail(form.email)) {
    const user = accounts.authenticate(form.email, password);
    if (user) return passwordAccepted(req, res, user, c);
    signinFails.hit(req.ip); addressFails.hit(form.email);
    return view(422, { error: NOT_CREATED });
  }
  let user;
  try { user = accounts.createUser({ email: form.email, name: form.name, password }); }
  catch { return view(422, { error: NOT_CREATED }); }       // two sign-ups with one address at the same moment
  accounts.sendVerification(user);
  req.flash('ok', 'Your account is ready. We sent a link to confirm your email address.');
  finish(req, res, user, c);
});

// Second step for accounts with two-factor sign-in.
function pendingUser(req) {
  const p = req.session.p2;
  if (!p || typeof p !== 'object' || !(p.x > Date.now())) { delete req.session.p2; return null; }
  const user = accounts.byId(p.u);
  if (!user || !user.totp_enabled || accounts.stamp(user) !== p.v) { delete req.session.p2; return null; }
  return user;
}
const codePage = (req, res, data = {}, status = 200) => res.status(status).render('account/code', { title: 'Sign-in code', noindex: true, mainClass: 'inner', bodyClass: 'authp authstep', ...data });
router.get('/signin/code', noStore, (req, res) => {
  if (req.account) return res.redirect('/account');
  if (!pendingUser(req)) return res.redirect('/signin');
  codePage(req, res);
});
router.post('/signin/code', noStore, (req, res) => {
  if (req.account) return res.redirect('/account');
  const user = pendingUser(req);
  if (!user) { req.flash('error', 'That took too long. Please sign in again.'); return res.redirect(303, '/signin'); }
  if (signinFails.blocked(req.ip)) return codePage(req, res, { error: TOO_MANY }, 429);
  if (codeFails.blocked(user.id)) return codePage(req, res, { error: ACCOUNT_PAUSED }, 429);
  if (!accounts.secondFactorOk(user, String(req.body.recovery || '').trim() || req.body.code)) {
    codeFails.hit(user.id); signinFails.hit(req.ip);
    return codePage(req, res, { error: 'That code was not accepted. Codes change every 30 seconds and work once.' }, 401);
  }
  const p = req.session.p2;
  finish(req, res, accounts.byId(user.id), { next: accounts.localPath(p.n), order: normalizeOrderNo(p.o) });
});

// The session row is deleted, so a copy of the cookie stops working too.
router.post('/signout', (req, res) => {
  signOut(req);
  req.destroySession();
  req.flash('ok', 'You are signed out.');
  res.redirect(303, '/signin');
});
router.get('/signout', (req, res) => res.redirect(req.account ? '/account' : '/signin'));

// ---- forgotten password ----------------------------------------------------------------------
const forgotPage = (req, res, data = {}, status = 200) => res.status(status).render('account/forgot', { title: 'Reset your password', noindex: true, mainClass: 'inner', bodyClass: 'authp authstep', form: {}, ...data });
router.get('/forgot', (req, res) => forgotPage(req, res, { form: { email: req.account ? req.account.email : '' } }));
router.post('/forgot', (req, res) => {
  const email = accounts.normEmail(req.body.email);
  if (!accounts.validEmail(email)) return forgotPage(req, res, { form: { email }, error: 'Enter a valid email address.' }, 422);
  if (forgotTries.blocked(req.ip)) return forgotPage(req, res, { form: { email }, error: TOO_MANY }, 429);
  forgotTries.hit(req.ip);
  const user = accounts.byEmail(email);
  if (user && !resetMails.blocked(email)) { resetMails.hit(email); accounts.sendReset(user); }
  forgotPage(req, res, { sent: email });               // the same answer whether or not the address has an account
});

const resetPage = (req, res, data = {}, status = 200) => res.status(status).render('account/reset', { title: 'Choose a new password', noindex: true, mainClass: 'inner', bodyClass: 'authp authstep', minPassword: accounts.PASSWORD_MIN, token: req.params.token, ...data });
router.get('/reset/:token', noStore, (req, res) => {
  if (!accounts.byResetToken(req.params.token)) return resetPage(req, res, { invalid: true }, 404);
  resetPage(req, res);
});
router.post('/reset/:token', noStore, (req, res) => {
  if (!resetPosts(req.ip)) return resetPage(req, res, { error: TOO_MANY }, 429);
  const user = accounts.byResetToken(req.params.token);
  if (!user) return resetPage(req, res, { invalid: true }, 404);
  const password = String(req.body.password || '');
  const problem = accounts.passwordProblem(password);
  if (problem) return resetPage(req, res, { error: problem }, 422);
  const fresh = accounts.resetPassword(user, password);    // also clears the token: the link works once
  accounts.sendPasswordChanged(fresh);
  addressFails.clear(fresh.email); codeFails.clear(fresh.id); passwordFails.clear(fresh.id);
  signOut(req);
  req.flash('ok', 'Your password was changed. Sign in with the new one.');
  res.redirect(303, '/signin');
});

// ---- email confirmation ----------------------------------------------------------------------
// The link opens a page with a button; only the POST confirms. Mail scanners that follow links change nothing.
const confirmPage = (req, res, data = {}, status = 200) => res.status(status).render('account/confirm', { title: 'Confirm your email address', noindex: true, mainClass: 'inner', bodyClass: 'authp authstep', token: req.params.token, ...data });
router.get('/account/confirm/:token', noStore, (req, res) => {
  const user = accounts.byVerifyToken(req.params.token);
  if (!user) return confirmPage(req, res, { invalid: true }, 404);
  confirmPage(req, res, { email: user.pending_email || user.email });
});
router.post('/account/confirm/:token', noStore, (req, res) => {
  const user = accounts.byVerifyToken(req.params.token);
  if (!user) return confirmPage(req, res, { invalid: true }, 404);
  const r = accounts.confirmEmail(user);
  if (!r.ok) return confirmPage(req, res, { invalid: true }, 409);
  req.flash('ok', 'Your email address is confirmed.');
  res.redirect(303, req.account && req.account.id === user.id ? '/account/details' : '/signin');
});

// ---- the account area (signed-in customers only) -----------------------------------------------
router.use('/account', noStore, (req, res, next) => {
  if (!req.account) {
    const back = req.method === 'GET' ? accounts.localPath(req.originalUrl) : '';
    return res.redirect(`/signin${back ? `?next=${encodeURIComponent(back)}` : ''}`);
  }
  accounts.claimOrdersByEmail(req.account);
  next();
});
function areaPage(req, res, view, data = {}, status = 200) {
  const me = accounts.profile(accounts.byId(req.account.id));
  res.status(status).render(`account/${view}`, { noindex: true, mainClass: 'inner', me, counts: accounts.counts(req.account.id), errors: {}, form: {}, minPassword: accounts.PASSWORD_MIN, ...data });
}
// Sensitive changes ask for the current password again, with a limit on wrong tries per account.
function currentPassword(req) {
  if (passwordFails.blocked(req.account.id)) return ACCOUNT_PAUSED;
  if (accounts.passwordOk(req.account, req.body.current_password)) return '';
  passwordFails.hit(req.account.id);
  return BAD_PASSWORD;
}

router.get('/account', (req, res) => {
  areaPage(req, res, 'overview', { title: 'My account', section: 'overview', ...accounts.overview(req.account.id) });
});

const ordersPage = (req, res, data = {}, status = 200) => areaPage(req, res, 'orders', { title: 'Orders', section: 'orders', orders: accounts.ordersOf(req.account.id), ...data }, status);
router.get('/account/orders', (req, res) => {
  ordersPage(req, res, { form: { order: normalizeOrderNo(req.query.order) } });
});
router.post('/account/orders/attach', (req, res) => {
  const raw = String(req.body.order || '').trim().slice(0, 20);
  const key = `${req.account.id}|${req.ip}`;
  if (attachFails.blocked(key)) return ordersPage(req, res, { form: { order: raw }, errors: { order: TOO_MANY } }, 429);
  if (orderMisses.blocked(req.ip)) return ordersPage(req, res, { form: { order: raw }, errors: { order: TOO_MANY_LOOKUPS } }, 429);
  const r = accounts.attachOrder(req.account, raw);
  if (r.code === 'notfound') orderMisses.hit(req.ip);
  if (r.ok) {
    req.flash('ok', r.code === 'already' ? `Order ${r.orderNo} is already in your account.` : `Order ${r.orderNo} was added to your account.`);
    return res.redirect(303, '/account/orders');
  }
  if (r.code !== 'example') attachFails.hit(key);
  ordersPage(req, res, { form: { order: raw }, errors: { order: accounts.attachMessage(r) } }, r.code === 'notfound' ? 404 : 422);
});

router.get('/account/reports', (req, res) => {
  areaPage(req, res, 'reports', { title: 'Reports', section: 'reports', reports: accounts.reportsOf(req.account.id) });
});

// ---- details: name and email address ----
const detailsPage = (req, res, data = {}, status = 200) => areaPage(req, res, 'details', { title: 'Details', section: 'details', ...data }, status);
router.get('/account/details', (req, res) => detailsPage(req, res));
router.post('/account/details', (req, res) => {
  accounts.setName(req.account, req.body.name);
  req.flash('ok', 'Your details were saved.');
  res.redirect(303, '/account/details');
});
router.post('/account/details/email', (req, res) => {
  const email = accounts.normEmail(req.body.email);
  const errors = {};
  if (!accounts.validEmail(email)) errors.email = 'Enter a valid email address.';
  else if (email === req.account.email) errors.email = 'That is already the address of this account.';
  if (!errors.email) { const bad = currentPassword(req); if (bad) errors.current_password = bad; }
  if (Object.keys(errors).length) return detailsPage(req, res, { form: { email }, errors }, 422);
  accounts.requestEmailChange(req.account, email);
  req.flash('ok', 'We sent a confirmation link to the new address.');
  res.redirect(303, '/account/details');
});
router.post('/account/details/email/cancel', (req, res) => {
  accounts.cancelPendingEmail(req.account);
  res.redirect(303, '/account/details');
});
// Sends the confirmation link again (for the new address if a change is waiting, else for the current one).
router.post('/account/details/verify', (req, res) => {
  const u = req.account;
  if (!u.email_verified || u.pending_email) {
    if (verifyMails.blocked(u.id)) req.flash('error', 'A link was sent several times already. Check your inbox, or try again in an hour.');
    else { verifyMails.hit(u.id); accounts.sendVerification(u); req.flash('ok', 'We sent the confirmation link again.'); }
  }
  res.redirect(303, accounts.localPath(req.body.back) || '/account/details');
});

// ---- security: password, two-factor sign-in, deleting the account ----
function securityPage(req, res, data = {}, status = 200) {
  const u = accounts.byId(req.account.id);
  const pending = !u.totp_enabled && u.totp_secret !== '';
  const brand = settings().brand_name;
  areaPage(req, res, 'security', {
    title: 'Security', section: 'security', totpOn: !!u.totp_enabled, totpPending: pending,
    secret: pending ? u.totp_secret.replace(/(.{4})/g, '$1 ').trim() : '',
    qrSvg: pending ? qr.svg(accounts.totpUri(u, brand), { fg: '#0c0d0b', bg: '#ffffff', quiet: 2 }) : '',
    recoveryLeft: u.totp_enabled ? accounts.recoveryHashes(u).length : 0, ...data,
  }, status);
}
router.get('/account/security', (req, res) => securityPage(req, res));
router.post('/account/security/password', (req, res) => {
  const errors = {};
  const bad = currentPassword(req);
  if (bad) errors.current_password = bad;
  const problem = accounts.passwordProblem(String(req.body.password || ''));
  if (problem) errors.password = problem;
  if (Object.keys(errors).length) return securityPage(req, res, { errors, open: 'password' }, 422);
  const fresh = accounts.setPassword(req.account, String(req.body.password));
  req.session.uv = accounts.stamp(fresh);                  // this session continues, every other one ends
  accounts.sendPasswordChanged(fresh);
  req.flash('ok', 'Your password was changed.');
  res.redirect(303, '/account/security');
});
router.post('/account/security/2fa/start', (req, res) => {
  if (req.account.totp_enabled) return res.redirect(303, '/account/security');
  const bad = currentPassword(req);
  if (bad) return securityPage(req, res, { errors: { totp_password: bad } }, 422);
  accounts.startTotp(req.account);
  res.redirect(303, '/account/security#two-factor');
});
router.post('/account/security/2fa/cancel', (req, res) => {
  accounts.cancelTotp(req.account);
  res.redirect(303, '/account/security#two-factor');
});
router.post('/account/security/2fa/confirm', (req, res) => {
  const u = req.account;
  if (u.totp_enabled || !u.totp_secret) return res.redirect(303, '/account/security');
  if (codeFails.blocked(u.id)) return securityPage(req, res, { errors: { code: ACCOUNT_PAUSED } }, 429);
  if (!accounts.checkTotp(u, req.body.code)) {
    codeFails.hit(u.id);
    return securityPage(req, res, { errors: { code: 'That code was not accepted. Enter the six digits the app shows right now.' } }, 422);
  }
  const codes = accounts.enableTotp(u);
  securityPage(req, res, { recoveryCodes: codes });        // shown once, never stored in readable form
});
router.post('/account/security/2fa/disable', (req, res) => {
  if (!req.account.totp_enabled) return res.redirect(303, '/account/security');
  const bad = currentPassword(req);
  if (bad) return securityPage(req, res, { errors: { totp_password: bad } }, 422);
  accounts.disableTotp(req.account);
  req.flash('ok', 'Two-factor sign-in is off.');
  res.redirect(303, '/account/security');
});
router.post('/account/delete', (req, res) => {
  const errors = {};
  const bad = currentPassword(req);
  if (bad) errors.delete_password = bad;
  else if (req.body.confirm !== '1') errors.delete_confirm = 'Tick the box to confirm.';
  if (Object.keys(errors).length) return securityPage(req, res, { errors }, 422);
  accounts.deleteUser(req.account);
  signOut(req);
  req.destroySession();
  req.flash('ok', 'Your account was deleted. Your orders stay reachable with their order IDs.');
  res.redirect(303, '/');
});

module.exports = router;
