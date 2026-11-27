'use strict';
const express = require('express');
const router = express.Router();
const { get, run, settings, setting } = require('../db');
const store = require('../store');
const payments = require('../payments');
const orders = require('../orders');
const mail = require('../mail');
const qr = require('../qr');
const { rateLimiter } = require('../util');

const orderLimit = rateLimiter(12, 60 * 60 * 1000);
const trackLimit = rateLimiter(40, 10 * 60 * 1000);
const clean = (v, n) => String(v || '').trim().replace(/\s+/g, ' ').slice(0, n);

function readForm(body) {
  return { email: clean(body.email, 160).toLowerCase(), notes: String(body.notes || '').trim().slice(0, 600), method: clean(body.method, 20), confirm: body.confirm === '1' };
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

router.get('/checkout', (req, res) => {
  const lines = store.cartLines(req.session.cart);
  if (!lines.length) return res.redirect('/cart');
  const m = payments.methods();
  res.render('checkout', { title: 'Checkout', lines, subtotal: store.subtotal(lines), m, form: { method: defaultMethod(m) }, errors: {} });
});

router.post('/checkout', async (req, res, next) => {
  try {
    const lines = store.cartLines(req.session.cart);
    if (!lines.length) return res.redirect('/cart');
    const m = payments.methods(settings());
    const form = readForm(req.body);
    const errors = validate(form, m);
    if (!Object.keys(errors).length && !orderLimit(req.ip)) errors.method = 'Too many orders from this connection. Try again later.';
    const subtotal = store.subtotal(lines);
    if (Object.keys(errors).length) return res.status(422).render('checkout', { title: 'Checkout', lines, subtotal, m, form, errors });

    const [kind, asset] = form.method.split(':');
    const pay = { method: kind };
    if (kind === 'crypto') {
      const c = m.crypto.find((x) => x.asset === asset);
      const quote = await payments.quoteCrypto(asset, subtotal);
      Object.assign(pay, { asset, amount: quote.amount, adjustCents: quote.adjustCents, rate: quote.rate, address: c.address, network: c.network });
    }
    const order = orders.createOrder({ email: form.email, notes: form.notes, lines, subtotal, pay });
    req.session.cart = [];
    await mail.sendOrderEmail(order.id, 'placed');

    if (kind === 'card') {
      const session = await payments.createStripeSession(order, orders.samplesOf(order.id));
      run('UPDATE orders SET stripe_session = ? WHERE id = ?', session.id, order.id);
      return res.redirect(303, session.url);
    }
    res.redirect(303, `/order/${order.order_no}?placed=1`);
  } catch (e) { next(e); }
});

// ---- tracking by order ID, no account -------------------------------------------------------
router.get('/track', (req, res) => {
  const raw = String(req.query.id || '').trim().slice(0, 20);
  if (!raw) return res.render('track', { title: 'Track an order' });
  if (!trackLimit(req.ip)) return res.status(429).render('track', { title: 'Track an order', query: raw, error: 'Too many lookups from this connection. Wait a few minutes and try again.' });
  const no = orders.normalizeOrderNo(raw);
  if (no && get('SELECT 1 AS x FROM orders WHERE order_no = ?', no)) return res.redirect(`/order/${no}`);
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

router.get('/order/:no', async (req, res, next) => {
  try {
    const no = orders.normalizeOrderNo(req.params.no);
    if (no && no !== req.params.no) return res.redirect(301, `/order/${no}`);
    let order = no ? get('SELECT * FROM orders WHERE order_no = ?', no) : null;
    if (!order) return res.status(404).render('track', { title: 'Track an order', query: req.params.no, notFound: true });
    if (req.query.session_id && order.pay_method === 'card') {
      try { order = await confirmStripe(order, String(req.query.session_id)); } catch (e) { console.error('[stripe] confirm failed:', e.message); }
    }
    const S = settings();
    const uri = order.pay_method === 'crypto' ? payments.paymentUri(order) : '';
    const events = orders.eventsOf(order.id);
    const reached = {}; for (const e of events) reached[e.status] = e.at;
    res.render('order', {
      title: `Order ${order.order_no}`, order, samples: orders.samplesOf(order.id), events, reached, noindex: true,
      flow: orders.FLOW, labels: orders.LABELS, step: orders.FLOW.indexOf(order.status),
      payQr: uri ? qr.svg(uri) : '', placeholders: S.wallets_are_placeholders === '1',
      justPlaced: req.query.placed === '1', cancelledPay: req.query.cancelled === '1',
    });
  } catch (e) { next(e); }
});

router.get('/order/:no/status.json', (req, res) => {
  const order = get('SELECT status, updated_at FROM orders WHERE order_no = ?', orders.normalizeOrderNo(req.params.no));
  if (!order) return res.status(404).json({ error: 'not_found' });
  res.set('Cache-Control', 'no-store').json(order);
});

// The customer tells us the sample is on its way (tracking number optional).
router.post('/order/:no/shipped', async (req, res, next) => {
  try {
    const order = get('SELECT * FROM orders WHERE order_no = ?', orders.normalizeOrderNo(req.params.no));
    if (!order) return res.redirect('/track');
    if (order.status === 'paid') {
      await orders.setStatus(order.id, 'in_transit', { actor: 'customer', ip: req.ip, carrier: clean(req.body.carrier, 40), tracking: clean(req.body.tracking, 60), note: 'Marked as shipped by the customer' });
      req.flash('ok', 'Thank you. The order is marked as shipped.');
    }
    res.redirect(`/order/${order.order_no}`);
  } catch (e) { next(e); }
});

router.post('/order/:no/pay', async (req, res, next) => {
  try {
    const order = get('SELECT * FROM orders WHERE order_no = ?', orders.normalizeOrderNo(req.params.no));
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

module.exports = { router, stripeWebhook };
