'use strict';
// Payment methods: crypto with a unique exact amount per order, Stripe Checkout, bank transfer.
const { get, setting, settings } = require('./db');
const config = require('./config');

const ASSETS = {
  BTC: { name: 'Bitcoin', decimals: 8, stable: false },
  USDT: { name: 'Tether', decimals: 2, stable: true },
  USDC: { name: 'USD Coin', decimals: 2, stable: true },
};

function methods(S = settings()) {
  const out = { crypto: [], card: false, bank: false };
  if (S.pay_crypto_enabled === '1') {
    if (S.btc_address) out.crypto.push({ asset: 'BTC', name: 'Bitcoin', network: 'Bitcoin', address: S.btc_address });
    if (S.usdt_address) out.crypto.push({ asset: 'USDT', name: 'Tether', network: S.usdt_network, address: S.usdt_address });
    if (S.usdc_address) out.crypto.push({ asset: 'USDC', name: 'USD Coin', network: S.usdc_network, address: S.usdc_address });
  }
  out.card = S.pay_card_enabled === '1' && !!S.stripe_secret_key;
  out.bank = S.pay_bank_enabled === '1' && !!S.bank_iban;
  out.any = out.crypto.length > 0 || out.card || out.bank;
  return out;
}

// BTC/USD: live spot price when reachable, otherwise the manual rate from the settings.
let rateCache = { at: 0, rate: 0 };
async function btcUsdRate() {
  const manual = parseFloat(setting('btc_usd_rate')) || 0;
  if (setting('btc_rate_auto') === '1') {
    if (Date.now() - rateCache.at < 5 * 60 * 1000 && rateCache.rate) return { rate: rateCache.rate, source: 'live' };
    try {
      const r = await fetch('https://api.coinbase.com/v2/prices/BTC-USD/spot', { signal: AbortSignal.timeout(3500) });
      const rate = parseFloat((await r.json()).data.amount);
      if (rate > 1000) { rateCache = { at: Date.now(), rate }; return { rate, source: 'live' }; }
    } catch { /* fall back to the manual rate */ }
  }
  return manual ? { rate: manual, source: 'manual' } : null;
}

const pendingWith = (asset, amount) => !!get("SELECT 1 AS x FROM orders WHERE status = 'pending' AND pay_method = 'crypto' AND pay_asset = ? AND pay_amount = ?", asset, amount);

// Returns the exact amount to request. Stablecoins: the total is lowered by 1–99 cents so that no two
// open orders ask for the same figure. BTC: the last three satoshi digits carry the offset instead.
async function quoteCrypto(asset, totalCents) {
  if (!ASSETS[asset]) throw new Error('Unsupported asset');
  if (ASSETS[asset].stable) {
    const start = 1 + Math.floor(Math.random() * 99);
    for (let i = 0; i < 99; i++) {
      const k = ((start + i - 1) % 99) + 1;
      const cents = totalCents - k;
      if (cents <= 0) continue;
      const amount = (cents / 100).toFixed(2);
      if (!pendingWith(asset, amount)) return { amount, adjustCents: -k, rate: '1.00' };
    }
    throw new Error('No unique amount available, try again shortly');
  }
  const r = await btcUsdRate();
  if (!r) throw Object.assign(new Error('Bitcoin is temporarily unavailable because no exchange rate is set.'), { expose: true, status: 503 });
  const sats = Math.round((totalCents / 100) / r.rate * 1e8);
  for (let i = 0; i < 200; i++) {
    const s = sats - (1 + Math.floor(Math.random() * 999));
    const amount = (s / 1e8).toFixed(8);
    if (s > 0 && !pendingWith(asset, amount)) return { amount, adjustCents: 0, rate: r.rate.toFixed(2) };
  }
  throw new Error('No unique amount available, try again shortly');
}

function paymentUri(order) {
  if (order.pay_asset === 'BTC') return `bitcoin:${order.pay_address}?amount=${order.pay_amount}&label=${encodeURIComponent('Order ' + order.order_no)}`;
  return order.pay_address;
}

// ---- Stripe Checkout ----------------------------------------------------------------------
function stripeClient() {
  const key = setting('stripe_secret_key');
  if (!key) return null;
  return require('stripe')(key);
}
async function createStripeSession(order, items) {
  const stripe = stripeClient();
  if (!stripe) throw new Error('Stripe is not configured');
  const line_items = items.map((i) => ({ quantity: i.qty, price_data: { currency: 'usd', unit_amount: i.unit_cents, product_data: { name: `${i.product_name} ${i.variant_label}` } } }));
  if (order.shipping_cents) line_items.push({ quantity: 1, price_data: { currency: 'usd', unit_amount: order.shipping_cents, product_data: { name: 'Shipping' } } });
  return stripe.checkout.sessions.create({
    mode: 'payment', customer_email: order.email, client_reference_id: order.order_no, line_items,
    metadata: { order_no: order.order_no },
    success_url: `${config.BASE_URL}/order/${order.token}?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${config.BASE_URL}/order/${order.token}?cancelled=1`,
  });
}

module.exports = { ASSETS, methods, btcUsdRate, quoteCrypto, paymentUri, stripeClient, createStripeSession };
