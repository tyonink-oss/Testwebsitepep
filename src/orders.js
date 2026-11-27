'use strict';
const { get, all, run, tx, now, setting, setSetting, audit } = require('./db');
const { token } = require('./util');
const mail = require('./mail');
const certs = require('./certs');

const STATUSES = ['pending', 'paid', 'packed', 'shipped', 'completed', 'refunded', 'cancelled'];
// Which moves the admin may make from each status.
const TRANSITIONS = {
  pending: ['paid', 'cancelled'],
  paid: ['packed', 'shipped', 'refunded'],
  packed: ['shipped', 'refunded'],
  shipped: ['completed', 'refunded'],
  completed: ['refunded'],
  refunded: [], cancelled: [],
};
const EMAIL_FOR = { paid: 'paid', packed: 'packed', shipped: 'shipped', completed: 'completed', refunded: 'refunded', cancelled: 'cancelled' };

function nextOrderNo() {
  const n = (parseInt(setting('order_seq'), 10) || 100400) + 1 + Math.floor(Math.random() * 6);
  setSetting('order_seq', n);
  return String(n);
}

// Creates the order and reserves stock in one transaction.
function createOrder({ customer, lines, totals, pay }) {
  return tx(() => {
    for (const l of lines) {
      const v = get('SELECT stock FROM variants WHERE id = ?', l.variant.id);
      if (!v || v.stock < l.qty) throw Object.assign(new Error(`${l.variant.product_name} ${l.variant.label} is no longer available in that quantity.`), { expose: true, status: 409 });
    }
    const orderNo = nextOrderNo();
    const at = now();
    const total = totals.total + (pay.adjustCents || 0);
    const info = run(`INSERT INTO orders (order_no, token, email, name, address1, address2, city, region, postal, country, phone, notes,
        subtotal_cents, shipping_cents, adjust_cents, total_cents, pay_method, pay_asset, pay_amount, pay_address, pay_network, pay_rate, status, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?)`,
      orderNo, token(18), customer.email, customer.name, customer.address1, customer.address2, customer.city, customer.region, customer.postal, customer.country, customer.phone, customer.notes,
      totals.subtotal, totals.shipping, pay.adjustCents || 0, total, pay.method, pay.asset || '', pay.amount || '', pay.address || '', pay.network || '', pay.rate || '', at, at);
    const orderId = Number(info.lastInsertRowid);
    for (const l of lines) {
      const cert = certs.currentForProduct(l.variant.pid);
      run('INSERT INTO order_items (order_id, variant_id, product_name, variant_label, sku, unit_cents, qty, batch_no, cert_id) VALUES (?,?,?,?,?,?,?,?,?)',
        orderId, l.variant.id, l.variant.product_name, l.variant.label, l.variant.sku, l.variant.price_cents, l.qty,
        cert ? cert.current.data.batch.number : '', cert ? cert.cert.public_id : '');
      run('UPDATE variants SET stock = stock - ? WHERE id = ?', l.qty, l.variant.id);
    }
    return get('SELECT * FROM orders WHERE id = ?', orderId);
  });
}

function restock(orderId) {
  for (const i of all('SELECT * FROM order_items WHERE order_id = ?', orderId)) {
    if (i.variant_id) run('UPDATE variants SET stock = stock + ? WHERE id = ?', i.qty, i.variant_id);
  }
}

// Moves an order to a new status, restocks on cancel, and sends the matching email.
async function setStatus(orderId, status, { actor = 'system', ip = '', reference, tracking_carrier, tracking_no, notify = true } = {}) {
  const order = get('SELECT * FROM orders WHERE id = ?', orderId);
  if (!order) throw new Error('Order not found');
  if (order.status === status) return order;
  if (!TRANSITIONS[order.status].includes(status)) throw Object.assign(new Error(`An order that is ${order.status} cannot be moved to ${status}.`), { expose: true, status: 409 });
  tx(() => {
    run('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?', status, now(), orderId);
    if (status === 'paid') run('UPDATE orders SET paid_at = ?, pay_reference = CASE WHEN ? != \'\' THEN ? ELSE pay_reference END WHERE id = ?', now(), reference || '', reference || '', orderId);
    if (status === 'shipped') run('UPDATE orders SET tracking_carrier = ?, tracking_no = ? WHERE id = ?', tracking_carrier || order.tracking_carrier, tracking_no || order.tracking_no, orderId);
    if (status === 'cancelled') restock(orderId);
    audit(actor, `order.${status}`, 'order', order.order_no, reference || tracking_no || '', ip);
  });
  if (notify && EMAIL_FOR[status]) await mail.sendOrderEmail(orderId, EMAIL_FOR[status]);
  return get('SELECT * FROM orders WHERE id = ?', orderId);
}

module.exports = { STATUSES, TRANSITIONS, createOrder, setStatus };
