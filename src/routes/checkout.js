'use strict';
const express = require('express');
const router = express.Router();
const { get, all, run, settings, setting } = require('../db');
const store = require('../store');
const payments = require('../payments');
const orders = require('../orders');
const mail = require('../mail');
const qr = require('../qr');
const countries = require('../countries');
const { rateLimiter } = require('../util');

const orderLimit = rateLimiter(12, 60 * 60 * 1000);
const clean = (v, n) => String(v || '').trim().replace(/\s+/g, ' ').slice(0, n);

function readForm(body) {
  return {
    email: clean(body.email, 160).toLowerCase(), name: clean(body.name, 120), address1: clean(body.address1, 160), address2: clean(body.address2, 160),
    city: clean(body.city, 100), region: clean(body.region, 100), postal: clean(body.postal, 20), country: clean(body.country, 2).toUpperCase(),
    phone: clean(body.phone, 40), notes: String(body.notes || '').trim().slice(0, 600),
    method: clean(body.method, 20), confirm: body.confirm === '1',
  };
}
function validate(f, m) {
  const e = {};
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email)) e.email = 'Enter a valid email address.';
  if (f.name.length < 2) e.name = 'Enter the recipient name.';
  if (f.address1.length < 3) e.address1 = 'Enter the street address.';
  if (!f.city) e.city = 'Enter the city.';
  if (f.postal.length < 2) e.postal = 'Enter the postal code.';
  if (!countries.find((c) => c[0] === f.country)) e.country = 'Select a country.';
  const [kind, asset] = f.method.split(':');
  const okMethod = (kind === 'crypto' && m.crypto.some((c) => c.asset === asset)) || (kind === 'card' && m.card) || (kind === 'bank' && m.bank);
  if (!okMethod) e.method = 'Choose a payment method.';
  if (!f.confirm) e.confirm = 'Confirm the research-use declaration to continue.';
  return e;
}

router.get('/checkout', (req, res) => {
  const lines = store.cartLines(req.session.cart);
  if (!lines.length) return res.redirect('/cart');
  const m = payments.methods();
  res.render('checkout', { title: 'Checkout', lines, totals: store.totals(lines), m, countries, form: { country: '', method: m.crypto[0] ? `crypto:${m.crypto[0].asset}` : m.card ? 'card' : m.bank ? 'bank' : '' }, errors: {} });
});

router.post('/checkout', async (req, res, next) => {
  try {
    const lines = store.cartLines(req.session.cart);
    if (!lines.length) return res.redirect('/cart');
    const S = settings();
    const m = payments.methods(S);
    const form = readForm(req.body);
    const errors = validate(form, m);
    if (!Object.keys(errors).length && !orderLimit(req.ip)) errors.method = 'Too many orders from this connection. Try again later.';
    const totals = store.totals(lines);
    if (Object.keys(errors).length) return res.status(422).render('checkout', { title: 'Checkout', lines, totals, m, countries, form, errors });

    const [kind, asset] = form.method.split(':');
    const pay = { method: kind };
    if (kind === 'crypto') {
      const c = m.crypto.find((x) => x.asset === asset);
      const quote = await payments.quoteCrypto(asset, totals.total);
      Object.assign(pay, { asset, amount: quote.amount, adjustCents: quote.adjustCents, rate: quote.rate, address: c.address, network: c.network });
    }
    const order = orders.createOrder({ customer: form, lines, totals, pay });
    req.session.cart = {};
    req.session.lastOrder = order.token;
    await mail.sendOrderEmail(order.id, 'placed');

    if (kind === 'card') {
      const items = all('SELECT * FROM order_items WHERE order_id = ?', order.id);
      const session = await payments.createStripeSession(order, items);
      run('UPDATE orders SET stripe_session = ? WHERE id = ?', session.id, order.id);
      return res.redirect(303, session.url);
    }
    res.redirect(303, `/order/${order.token}`);
  } catch (e) { next(e); }
});

// Confirms a Stripe payment for an order (used by the return URL and by the webhook).
async function confirmStripe(order, sessionId) {
  const stripe = payments.stripeClient();
  if (!stripe || order.status !== 'pending') return order;
  const id = sessionId || order.stripe_session;
  if (!id || id !== order.stripe_session) return order;
  const session = await stripe.checkout.sessions.retrieve(id);
  if (session.payment_status === 'paid') return orders.setStatus(order.id, 'paid', { actor: 'stripe', reference: String(session.payment_intent || session.id) });
  return order;
}

router.get('/order/:token', async (req, res, next) => {
  try {
    let order = get('SELECT * FROM orders WHERE token = ?', req.params.token);
    if (!order) return res.status(404).render('error', { title: 'Order not found', code: 404, message: 'This order link is not valid.' });
    if (req.query.session_id && order.pay_method === 'card') {
      try { order = await confirmStripe(order, String(req.query.session_id)); } catch (e) { console.error('[stripe] confirm failed:', e.message); }
    }
    const items = all('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', order.id);
    const S = settings();
    const uri = order.pay_method === 'crypto' ? payments.paymentUri(order) : '';
    res.render('order', {
      title: `Order ${order.order_no}`, order, items, noindex: true,
      payQr: uri ? qr.svg(uri) : '', payUri: uri,
      placeholders: S.wallets_are_placeholders === '1',
      steps: ['pending', 'paid', 'packed', 'shipped', 'completed'],
      cancelledPay: req.query.cancelled === '1',
    });
  } catch (e) { next(e); }
});

// Lets the order page notice a status change without a reload.
router.get('/order/:token/status.json', (req, res) => {
  const order = get('SELECT status, updated_at FROM orders WHERE token = ?', req.params.token);
  if (!order) return res.status(404).json({ error: 'not_found' });
  res.set('Cache-Control', 'no-store').json(order);
});

// Customer can restart a card payment that was abandoned on the Stripe page.
router.post('/order/:token/pay', async (req, res, next) => {
  try {
    const order = get('SELECT * FROM orders WHERE token = ?', req.params.token);
    if (!order || order.status !== 'pending' || order.pay_method !== 'card') return res.redirect(`/order/${req.params.token}`);
    const session = await payments.createStripeSession(order, all('SELECT * FROM order_items WHERE order_id = ?', order.id));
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
    if (order && order.status === 'pending' && s.payment_status === 'paid') {
      await orders.setStatus(order.id, 'paid', { actor: 'stripe', reference: String(s.payment_intent || s.id) });
    }
  }
  res.json({ received: true });
}

module.exports = { router, stripeWebhook };
