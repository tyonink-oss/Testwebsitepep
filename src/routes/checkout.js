'use strict';
const express = require('express');
const router = express.Router();
const { get, all, run, settings, setting } = require('../db');
const store = require('../store');
const payments = require('../payments');
const orders = require('../orders');
const mail = require('../mail');
const qr = require('../qr');
const { rateLimiter, token } = require('../util');
const { limiter } = require('../accounts');

const orderLimit = rateLimiter(12, 60 * 60 * 1000);
const trackLimit = rateLimiter(40, 10 * 60 * 1000);
// An order ID is the only key to a guest order, so every route that looks one up is limited per connection:
// strictly for IDs that match no order (40 per 10 minutes, counted together with /track), and generously for
// everything else (an open order page asks for its status every 20 seconds, 30 times in 10 minutes).
const orderMisses = limiter(40, 10 * 60 * 1000);
const orderLookups = rateLimiter(600, 10 * 60 * 1000);
const TOO_MANY_LOOKUPS = 'Too many lookups from this connection. Wait a few minutes and try again.';
const clean = (v, n) => String(v || '').trim().replace(/\s+/g, ' ').slice(0, n);

function readForm(body) {
  return {
    email: clean(body.email, 160).toLowerCase(), notes: String(body.notes || '').trim().slice(0, 600), method: clean(body.method, 20),
    confirm: body.confirm === '1', allow_public: body.allow_public === '1',
  };
}
function validate(f, m) {
  const e = {};
  if (f.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email)) e.email = 'That email address does not look right. Leave it empty to order without one.';
  const [kind, asset] = f.method.split(':');
  const ok = (kind === 'crypto' && m.crypto.some((c) => c.asset === asset)) || (kind === 'card' && m.card) || (kind === 'bank' && m.bank);
  if (!ok) e.method = 'Choose a payment method.';
  if (!f.confirm) e.confirm = 'Confirm the declaration to continue.';
  return e;
}
const defaultMethod = (m) => (m.crypto[0] ? `crypto:${m.crypto[0].asset}` : m.card ? 'card' : m.bank ? 'bank' : '');

// ---- the turnaround that is promised: what was ordered decides it ---------------------------------
// Each test has its own turnaround in working days (Admin > Tests). An add-on changes it the way its catalog text
// says: "Adds 14 days to the turnaround" (sterility) or "results within 48 hours of receipt" (rush). The order takes
// as long as its slowest sample. items: [{ days, addons: [slug] }]
function turnaround(items) {
  const texts = new Map(all('SELECT slug, description FROM addons').map((a) => [a.slug, a.description]));
  const target = parseInt(setting('turnaround_target_days'), 10) || 5;
  let days = 0, hours = 0, allRush = items.length > 0;
  for (const it of items) {
    const base = Number(it.days) > 0 ? Number(it.days) : target;
    let add = 0, within = 0;
    for (const slug of it.addons || []) {
      const t = String(texts.get(slug) || '');
      const a = /\badds\s+(\d{1,3})\s+(?:working\s+)?days?\b/i.exec(t), w = /\bwithin\s+(\d{1,3})\s+hours\b/i.exec(t);
      if (a) add += Number(a[1]);
      if (w) within = within ? Math.min(within, Number(w[1])) : Number(w[1]);
    }
    // rush, unless something that adds time was chosen with it (the cart never allows rush with sterility)
    if (within && !add) { hours = Math.max(hours, within); days = Math.max(days, Math.ceil(within / 24)); } else { allRush = false; days = Math.max(days, base + add); }
  }
  if (!items.length) days = target;
  if (allRush) return { rush: true, hours, days, results: `Results within ${hours} hours of receipt`, short: `within ${hours} h`, arrival: `within ${hours} hours of arrival`, receipt: `within ${hours} hours of receipt` };
  const wd = days === 1 ? 'working day' : 'working days';
  return { rush: false, days, results: `Results in about ${days} ${wd}`, short: `about ${days} ${wd.replace(' ', '\u00a0')}`, arrival: `about ${days} ${wd} after arrival`, receipt: `about ${days} ${wd} after we receive it` };
}
const turnaroundOfLines = (lines) => turnaround(lines.map((l) => ({ days: l.test.turnaround_days, addons: l.addons.map((a) => a.slug) })));
const checkoutView = (lines) => ({ title: 'Checkout', lines, subtotal: store.subtotal(lines), addonCount: lines.reduce((n, l) => n + l.addons.length, 0), stats: store.liveStats(), turnaround: turnaroundOfLines(lines), noindex: true });

// "Place order" works once per checkout: the form carries a one-time token kept in the session (cot). A second
// submit of the same token (a double tap, a reload, a second tab) goes to the order the first one created.
const placing = new Map();                                 // token -> promise of the order ID, while it is being made
const checkoutToken = (req) => { if (!req.session.cot) req.session.cot = token(12); return req.session.cot; };

router.get('/checkout', (req, res) => {
  const lines = store.cartLines(req.session.cart);
  if (!lines.length) return res.redirect('/cart');
  const m = payments.methods();
  res.render('checkout', { ...checkoutView(lines), m, form: { email: req.user ? req.user.email : '', method: defaultMethod(m) }, errors: {}, cot: checkoutToken(req) });
});

router.post('/checkout', async (req, res, next) => {
  const cot = typeof req.body.cot === 'string' ? req.body.cot.slice(0, 40) : '';
  let made = null;
  try {
    const placed = req.session.placed;
    const already = (cot && placed && placed.t === cot && placed.no) || (cot && placing.has(cot) ? await placing.get(cot) : '');
    if (already) return res.redirect(303, `/order/${already}?placed=1`);
    const lines = store.cartLines(req.session.cart);
    if (!lines.length) return res.redirect('/cart');
    const m = payments.methods(settings());
    const form = readForm(req.body);
    const errors = validate(form, m);
    if (!Object.keys(errors).length && !orderLimit(req.ip)) errors.limit = 'Too many orders from this connection. Try again later.';   // not a field error: shown on its own, unlinked
    const subtotal = store.subtotal(lines);
    if (Object.keys(errors).length) return res.status(422).render('checkout', { ...checkoutView(lines), m, form, errors, cot: checkoutToken(req) });
    // from here on (no await before this line) a second submit of this token waits for this order
    if (cot) placing.set(cot, new Promise((resolve) => { made = resolve; }));

    const [kind, asset] = form.method.split(':');
    const pay = { method: kind };
    if (kind === 'crypto') {
      const c = m.crypto.find((x) => x.asset === asset);
      const quote = await payments.quoteCrypto(asset, subtotal);
      Object.assign(pay, { asset, amount: quote.amount, adjustCents: quote.adjustCents, rate: quote.rate, address: c.address, network: c.network });
    }
    const order = orders.createOrder({ email: form.email, notes: form.notes, lines, subtotal, pay, userId: req.user ? req.user.id : null });
    if (form.allow_public) run('UPDATE orders SET allow_public = 1 WHERE id = ?', order.id);
    req.session.cart = [];
    if (cot) { req.session.placed = { t: cot, no: order.order_no }; delete req.session.cot; made(order.order_no); }
    await mail.sendOrderEmail(order.id, 'placed');

    if (kind === 'card') {
      const session = await payments.createStripeSession(order, orders.samplesOf(order.id));
      run('UPDATE orders SET stripe_session = ? WHERE id = ?', session.id, order.id);
      return res.redirect(303, session.url);
    }
    res.redirect(303, `/order/${order.order_no}?placed=1`);
  } catch (e) { next(e); } finally {
    if (made) { made(''); setTimeout(() => placing.delete(cot), 10 * 60 * 1000).unref(); }
  }
});

// ---- tracking by order ID, no account -------------------------------------------------------
// The tracking page links to the example order while one exists.
router.use('/track', (req, res, next) => { res.locals.exampleOrderNo = orders.exampleOrderNo(); next(); });
router.get('/track', (req, res) => {
  const raw = String(req.query.id || '').trim().slice(0, 20);
  if (!raw) return res.render('track', { title: 'Track an order' });
  if (!trackLimit(req.ip) || orderMisses.blocked(req.ip)) return res.status(429).render('track', { title: 'Track an order', query: raw, error: TOO_MANY_LOOKUPS });
  const no = orders.normalizeOrderNo(raw);
  if (no && get('SELECT 1 AS x FROM orders WHERE order_no = ?', no)) return res.redirect(`/order/${no}`);
  orderMisses.hit(req.ip);
  res.status(404).render('track', { title: 'Track an order', query: raw, notFound: true });
});

async function confirmStripe(order, sessionId) {
  const stripe = payments.stripeClient();
  if (!stripe || order.status !== 'awaiting_payment') return order;
  const id = sessionId || order.stripe_session;
  if (!id || id !== order.stripe_session) return order;
  const session = await stripe.checkout.sessions.retrieve(id);
  if (session.payment_status === 'paid') return orders.setStatus(order.id, 'paid', { actor: 'stripe', reference: String(session.payment_intent || session.id), note: 'Card payment' });
  return order;
}

// ---- the order page: one template, rendered by status ---------------------------------------
const STEPS = [
  { key: 'awaiting_payment', icon: 'wallet', label: 'Payment', now: 'Waiting for you', cap: 'waiting for you' },
  { key: 'paid', icon: 'check-circle-2', label: 'Confirmed', now: 'Send your sample', cap: 'send your sample' },
  { key: 'in_transit', icon: 'truck', label: 'In transit', now: 'On its way', cap: 'on its way to the lab' },
  { key: 'received', icon: 'package-check', label: 'Received', now: 'Logged in', cap: 'logged in at the lab' },
  { key: 'in_analysis', icon: 'flask-conical', label: 'In analysis', now: 'Running', cap: 'measurements are running' },
  { key: 'analysis_complete', icon: 'clipboard-check', label: 'Complete', now: 'In review', cap: 'results are being reviewed' },
  { key: 'certificate_issued', icon: 'file-check', label: 'Report', now: 'Ready', cap: '' },
];
const HEADLINE = {
  awaiting_payment: 'Awaiting payment', paid: 'Payment confirmed', in_transit: 'Sample in transit', received: 'Sample received', in_analysis: 'In analysis',
  analysis_complete: 'Analysis complete', certificate_issued: 'Report ready', cancelled: 'Cancelled', refunded: 'Refunded',
};
const PILL = { awaiting_payment: 'pay', paid: 'done', in_transit: 'wait', received: 'run', in_analysis: 'run', analysis_complete: 'run', certificate_issued: 'done', cancelled: '', refunded: '' };
const EVENT = {
  awaiting_payment: 'Order placed', paid: 'Payment confirmed', in_transit: 'Marked as sent', received: 'Sample received at the lab', in_analysis: 'Analysis started',
  analysis_complete: 'Analysis complete', certificate_issued: 'Report issued and signed', cancelled: 'Order cancelled', refunded: 'Order refunded',
};
// Notes the system writes by itself; anything else was typed by the laboratory for the customer.
const AUTO_NOTES = new Set(['', 'Order placed', 'Marked as shipped by the customer', 'All certificates issued', 'All reports issued', 'All reports published', 'Card payment']);
const COIN = { BTC: '₿', USDT: '₮', USDC: '$' };
const shortDay = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const shortTime = (iso) => `${shortDay(iso)} · ${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
const payLabel = (order) => (order.pay_method === 'crypto' ? `${order.pay_amount} ${order.pay_asset}` : '');

function orderView(order, req) {
  const S = settings();
  const samples = orders.samplesOf(order.id).map((s) => {
    const report = s.cert ? store.certificateSummary(s.cert.public_id) : null;
    // a revoked report says when and why; it is never shown as a result
    if (report && report.status === 'revoked') {
      const c = get('SELECT revoked_at, revoke_reason FROM certificates WHERE public_id = ?', s.cert.public_id) || {};
      Object.assign(report, { revoked_at: c.revoked_at || '', revoke_reason: String(c.revoke_reason || '').trim().replace(/\.+$/, '') });
    }
    return { ...s, thumb: store.thumbOf({ id: s.test_id, slug: s.test_slug }), report };
  });
  const events = orders.eventsOf(order.id);
  const reached = {}; for (const e of events) reached[e.status] = e.at;
  const ended = order.status === 'cancelled' || order.status === 'refunded';
  const step = orders.FLOW.indexOf(order.status);
  const addonCount = samples.reduce((n, s) => n + s.addons.length, 0);
  const summary = plural(samples.length, 'sample') + (addonCount ? `, ${plural(addonCount, 'add-on')}` : '');
  const promised = turnaround(samples.map((s) => ({ days: (get('SELECT turnaround_days FROM tests WHERE id = ?', s.test_id) || {}).turnaround_days, addons: s.addons.map((a) => a.slug) })));
  const revoked = samples.filter((s) => s.report && s.report.status === 'revoked').length;
  // the carrier's tracking number is the customer's: anyone with the order ID sees only its last characters
  const tracking = order.inbound_tracking ? `…${order.inbound_tracking.length > 4 ? order.inbound_tracking.slice(-4) : ''}` : '';

  const steps = STEPS.map((s, i) => {
    // A cancelled or refunded order marks only what really happened: the payment step needs a payment, not just the order.
    const happened = reached[s.key] && (s.key !== 'awaiting_payment' || reached.paid);
    let state = ended ? (happened ? 'done' : '') : i < step ? 'done' : i === step ? 'cur' : '';
    let small = '', icon = s.icon;
    if (state === 'done') small = reached[s.key] ? shortDay(reached[s.key]) : '';
    else if (state === 'cur') small = s.key === 'certificate_issued' && reached[s.key] ? shortDay(reached[s.key]) : s.now;
    else if (s.key === 'certificate_issued' && !ended) small = promised.short;
    // a revoked report is no success: the last step is marked void, never green or checked
    if (s.key === 'certificate_issued' && state === 'cur' && revoked) { state = 'void'; icon = 'file-x'; small = revoked === samples.length ? 'Revoked' : `${revoked} of ${samples.length} revoked`; }
    return { ...s, state, small, icon };
  });
  // where a cancelled or refunded order stopped: the step after the last one that happened says so, with no date
  if (ended) {
    const stop = steps.map((s) => s.state).lastIndexOf('done') + 1;
    if (stop < steps.length) Object.assign(steps[stop], { state: 'end', icon: 'ban', small: HEADLINE[order.status] });
  }
  const cur = ended ? null : STEPS[step];
  // an issued report that was revoked is not "ready"
  const headline = order.status === 'certificate_issued' && revoked ? (samples.length === 1 ? 'Report revoked' : `${revoked} of ${samples.length} reports revoked`) : HEADLINE[order.status];
  const caption = ended ? { text: HEADLINE[order.status], tail: '' } : { text: `Step ${step + 1} of 7`, strong: headline, tail: cur && cur.cap ? `, ${cur.cap}` : '' };

  // History: what happened (newest first), then what is still to come.
  const certIds = samples.filter((s) => s.cert).map((s) => s.cert.public_id);
  // Every report of the order, revoked ones and their replacements included: the history lists each revocation.
  const certRows = all('SELECT c.id, c.public_id, c.sample_id, c.status, c.created_at, c.revoked_at, c.revoke_reason FROM certificates c JOIN order_samples s ON s.id = c.sample_id WHERE s.order_id = ? ORDER BY c.id', order.id);
  // The reports that stood when the order completed: issued by then and not revoked by then.
  const validAt = (c, at) => c.created_at <= at && !(c.status === 'revoked' && c.revoked_at && c.revoked_at <= at);
  const firstIds = (at) => { const ids = certRows.filter((c) => validAt(c, at)).map((c) => c.public_id); return ids.length ? ids : certIds; };
  const completedWith = new Set(events.filter((e) => e.status === 'certificate_issued').flatMap((e) => firstIds(e.at)));
  const detail = (e) => {
    if (e.status === 'awaiting_payment') return order.status === 'awaiting_payment' && payLabel(order) ? `Waiting for payment of ${payLabel(order)}` : summary;
    if (e.status === 'paid') return payLabel(order);
    if (e.status === 'in_transit') return [order.inbound_carrier, tracking && `tracking ${tracking}`].filter(Boolean).join(' · ');
    if (e.status === 'received') return `Logged in as ${samples.map((s) => s.sample_code).join(', ')}`;
    if (e.status === 'certificate_issued') return firstIds(e.at).join(', ');
    return '';
  };
  const history = events.slice().reverse().map((e) => ({
    title: EVENT[e.status] || orders.LABELS[e.status] || e.status, detail: detail(e), note: AUTO_NOTES.has(e.note) ? '' : e.note, when: shortTime(e.at), at: e.at,
  }));
  for (const c of certRows) {
    const reason = String(c.revoke_reason || '').trim().replace(/\.+$/, '');
    if (c.status === 'revoked' && c.revoked_at) history.push({ title: 'Report revoked', detail: c.public_id, note: reason ? `Reason: ${reason}.` : '', when: shortTime(c.revoked_at), at: c.revoked_at });
    // a replacement has an entry of its own unless the completion entry already names it
    if (!completedWith.has(c.public_id) && certRows.some((r) => r.sample_id === c.sample_id && r.id < c.id && r.status === 'revoked')) history.push({ title: 'Replacement report issued and signed', detail: c.public_id, note: '', when: shortTime(c.created_at), at: c.created_at });
  }
  // a correction is a new signed revision of a report: the history names it with its note, like a revocation
  const corrections = all('SELECT c.public_id, r.rev, r.issued_at, r.change_note FROM cert_revisions r JOIN certificates c ON c.id = r.certificate_id JOIN order_samples s ON s.id = c.sample_id WHERE s.order_id = ? AND r.rev > 1 ORDER BY r.id', order.id);
  for (const r of corrections) {
    const note = String(r.change_note || '').trim().replace(/\.+$/, '');
    history.push({ title: `Report corrected (revision ${r.rev})`, detail: r.public_id, note: note && note !== 'Revision' ? `Correction: ${note}.` : '', when: shortTime(r.issued_at), at: r.issued_at });
  }
  history.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));        // newest first; events of the same moment keep their order
  const todo = ended ? [] : [['paid', 'Payment confirmed'], ['received', 'Sample received at the lab'], ['certificate_issued', 'Report issued']]
    .filter(([key]) => !reached[key] && orders.FLOW.indexOf(key) > step).map(([, label]) => label);

  let finished = '';
  if (order.status === 'certificate_issued' && reached.certificate_issued && !revoked) {
    const days = Math.round((new Date(reached.certificate_issued) - new Date(order.created_at)) / 86400000);
    finished = days >= 1 ? `finished in ${plural(days, 'day')}` : 'finished the same day';
  }
  // The part of the amount that makes it unique to this order is set apart: the cents for stablecoins, the last digits for BTC.
  let amount = null;
  if (order.pay_method === 'crypto' && order.pay_amount) {
    const cut = order.pay_asset === 'BTC' ? order.pay_amount.length - 3 : order.pay_amount.indexOf('.') + 1;
    amount = cut > 0 ? { head: order.pay_amount.slice(0, cut), tail: order.pay_amount.slice(cut) } : { head: order.pay_amount, tail: '' };
  }
  const uri = order.pay_method === 'crypto' ? payments.paymentUri(order) : '';
  // Who may keep this order in an account (src/accounts.js attachOrder): the address it was placed with, or anyone
  // with the ID while no report of an order without an address has been published.
  const keep = order.email ? 'email' : get('SELECT 1 AS x FROM certificates c JOIN order_samples s ON s.id = c.sample_id WHERE s.order_id = ? LIMIT 1', order.id) ? '' : 'id';
  return {
    title: `Order ${order.order_no}`, order, samples, events, reached, noindex: true, ended, step, steps, caption, history, todo, summary, finished, amount, turnaround: promised, tracking,
    flow: orders.FLOW, labels: orders.LABELS, headline, pill: revoked && order.status === 'certificate_issued' ? 'fail' : PILL[order.status], coin: COIN[order.pay_asset] || '',
    payQr: uri ? qr.svg(uri, { fg: '#0c0d0b', bg: '#ffffff', quiet: 1 }) : '', placeholders: S.wallets_are_placeholders === '1',
    justPlaced: req.query.placed === '1', cancelledPay: req.query.cancelled === '1',
    // only claim an email when the confirmation actually went out (without SMTP it is only stored in the outbox)
    emailed: !!(order.email && get("SELECT 1 AS x FROM emails WHERE order_id = ? AND kind = 'placed' AND status = 'sent' LIMIT 1", order.id)),
    canChoosePublic: !ended && order.status !== 'certificate_issued', anyReport: samples.some((s) => s.report),
    // a revoked report is not offered for sharing; the card goes when no valid report is left
    shareable: samples.filter((s) => s.report && s.report.status !== 'revoked').length,
    rateText: order.pay_rate && Number(order.pay_rate) > 0 ? `$${Number(order.pay_rate).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '',
    // the example order is nobody's to keep: it offers no account
    guest: !order.user_id && !req.user && !order.is_demo && !!keep, keep, mine: !!(req.user && order.user_id === req.user.id),
    isExample: !!order.is_demo,
    example: store.certificateRows({ publicOnly: true, limit: 40 }).find((r) => r.is_demo && r.status === 'active') || null,
  };
}

// Every route under /order/<ID> passes here. A connection over either limit gets 429 whether or not the order
// exists, so the answer reveals nothing; a miss is counted where the order is not found.
router.use('/order/:no', (req, res, next) => {
  if (!orderMisses.blocked(req.ip) && orderLookups(req.ip)) return next();
  res.set('Retry-After', '600');
  if (req.path === '/status.json') return res.status(429).json({ error: 'rate_limited' });
  res.status(429).render('track', { title: 'Track an order', query: String(req.params.no || '').slice(0, 20), error: TOO_MANY_LOOKUPS });
});

router.get('/order/:no', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');                  // payment details and reports: never kept in a shared cache
    // /order/example: a link that keeps working whatever number the example order has
    if (/^example$/i.test(req.params.no)) { const ex = orders.exampleOrderNo(); return res.redirect(302, ex ? `/order/${ex}` : '/track'); }
    const no = orders.normalizeOrderNo(req.params.no);
    if (no && no !== req.params.no) return res.redirect(301, `/order/${no}`);
    let order = no ? get('SELECT * FROM orders WHERE order_no = ?', no) : null;
    if (!order) { orderMisses.hit(req.ip); return res.status(404).render('track', { title: 'Track an order', query: req.params.no, notFound: true, exampleOrderNo: orders.exampleOrderNo() }); }
    if (req.query.session_id && order.pay_method === 'card') {
      try { order = await confirmStripe(order, String(req.query.session_id)); } catch (e) { console.error('[stripe] confirm failed:', e.message); }
    }
    res.render('order', orderView(order, req));
  } catch (e) { next(e); }
});

router.get('/order/:no/status.json', (req, res) => {
  const order = get('SELECT status, updated_at FROM orders WHERE order_no = ?', orders.normalizeOrderNo(req.params.no));
  if (!order) { orderMisses.hit(req.ip); return res.status(404).json({ error: 'not_found' }); }
  res.set('Cache-Control', 'no-store').json(order);
});

// The customer tells us the sample is on its way (tracking number optional).
router.post('/order/:no/shipped', async (req, res, next) => {
  try {
    const order = get('SELECT * FROM orders WHERE order_no = ?', orders.normalizeOrderNo(req.params.no));
    if (!order) { orderMisses.hit(req.ip); return res.redirect('/track'); }
    if (order.status === 'paid') {
      await orders.setStatus(order.id, 'in_transit', { actor: 'customer', ip: req.ip, carrier: clean(req.body.carrier, 40), tracking: clean(req.body.tracking, 60), note: 'Marked as shipped by the customer' });
      req.flash('ok', 'Thank you. The order is marked as sent.');
    }
    res.redirect(`/order/${order.order_no}`);
  } catch (e) { next(e); }
});

// The customer decides whether the result may be listed in the public results. Open until the report is issued.
router.post('/order/:no/public', (req, res) => {
  const order = get('SELECT * FROM orders WHERE order_no = ?', orders.normalizeOrderNo(req.params.no));
  if (!order) { orderMisses.hit(req.ip); return res.redirect('/track'); }
  if (!['certificate_issued', 'cancelled', 'refunded'].includes(order.status)) {
    const on = req.body.allow_public === '1' ? 1 : 0;
    run('UPDATE orders SET allow_public = ? WHERE id = ?', on, order.id);
    req.flash('ok', on ? 'Your result will be listed in the public results when it is ready.' : 'Your result stays private.');
  }
  res.redirect(`/order/${order.order_no}#share`);
});

router.post('/order/:no/pay', async (req, res, next) => {
  try {
    const order = get('SELECT * FROM orders WHERE order_no = ?', orders.normalizeOrderNo(req.params.no));
    if (!order) orderMisses.hit(req.ip);
    if (!order || order.status !== 'awaiting_payment' || order.pay_method !== 'card') return res.redirect(`/order/${req.params.no}`);
    const session = await payments.createStripeSession(order, orders.samplesOf(order.id));
    run('UPDATE orders SET stripe_session = ? WHERE id = ?', session.id, order.id);
    res.redirect(303, session.url);
  } catch (e) { next(e); }
});

async function stripeWebhook(req, res) {
  const stripe = payments.stripeClient();
  const secret = setting('stripe_webhook_secret');
  if (!stripe || !secret) return res.status(400).send('Stripe webhook is not configured');
  let event;
  try { event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], secret); }
  catch (e) { return res.status(400).send(`Webhook signature check failed: ${e.message}`); }
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const s = event.data.object;
    const order = get('SELECT * FROM orders WHERE stripe_session = ?', s.id);
    if (order && order.status === 'awaiting_payment' && s.payment_status === 'paid') {
      await orders.setStatus(order.id, 'paid', { actor: 'stripe', reference: String(s.payment_intent || s.id), note: 'Card payment' });
    }
  }
  res.json({ received: true });
}

// orderMisses is shared with the other routes that resolve an order ID (src/routes/account.js).
module.exports = { router, stripeWebhook, turnaroundOfLines, orderMisses };
