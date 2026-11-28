'use strict';
const { get, all, run, tx, now, audit } = require('./db');
const { randomChars } = require('./util');
const mail = require('./mail');

// The life of an order, in the order a customer sees it.
const FLOW = ['awaiting_payment', 'paid', 'in_transit', 'received', 'in_analysis', 'analysis_complete', 'certificate_issued'];
const LABELS = {
  awaiting_payment: 'Awaiting payment', paid: 'Payment confirmed', in_transit: 'Sample in transit', received: 'Sample received',
  in_analysis: 'In analysis', analysis_complete: 'Analysis complete', certificate_issued: 'Report issued', cancelled: 'Cancelled', refunded: 'Refunded',
};
const STATUSES = FLOW.concat(['cancelled', 'refunded']);
// Allowed moves: forward along the flow (steps may be skipped), cancel before payment, refund after it.
function allowed(from) {
  if (from === 'cancelled' || from === 'refunded') return [];
  const i = FLOW.indexOf(from);
  const next = FLOW.slice(i + 1);
  if (from === 'awaiting_payment') return ['paid', 'cancelled'];
  return next.concat(['refunded']);
}

const normalizeOrderNo = (input) => {
  let s = String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.startsWith('ORD')) s = s.slice(3);
  return s.length === 5 ? `ORD-${s}` : '';
};

const ORDER_NO = /^ORD-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}$/;

// lines: [{ test, addons:[{slug,name,price_cents}], declared_amount, lot, manufacturer, line_cents }]
// The example order (src/seed.js) passes a fixed order number, isDemo and the time it was placed; the checkout never does.
function createOrder({ email, notes, lines, subtotal, pay, userId = null, orderNo: wanted = '', isDemo = false, at: placedAt = '' }) {
  return tx(() => {
    let orderNo = ORDER_NO.test(wanted) && !get('SELECT 1 AS x FROM orders WHERE order_no = ?', wanted) ? wanted : '';
    while (!orderNo || get('SELECT 1 AS x FROM orders WHERE order_no = ?', orderNo)) orderNo = `ORD-${randomChars(5)}`;
    const at = placedAt || now();
    const info = run(`INSERT INTO orders (order_no, email, notes, subtotal_cents, adjust_cents, total_cents, pay_method, pay_asset, pay_amount, pay_address, pay_network, pay_rate, status, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'awaiting_payment',?,?)`,
      orderNo, email || '', notes || '', subtotal, pay.adjustCents || 0, subtotal + (pay.adjustCents || 0), pay.method, pay.asset || '', pay.amount || '', pay.address || '', pay.network || '', pay.rate || '', at, at);
    const orderId = Number(info.lastInsertRowid);
    if (userId) run('UPDATE orders SET user_id = ? WHERE id = ?', userId, orderId);
    if (isDemo) run('UPDATE orders SET is_demo = 1 WHERE id = ?', orderId);
    lines.forEach((l, i) => {
      run('INSERT INTO order_samples (order_id, sample_code, test_id, test_slug, test_name, price_cents, addons, declared_amount, lot, manufacturer) VALUES (?,?,?,?,?,?,?,?,?,?)',
        orderId, `${orderNo}-${i + 1}`, l.test.id, l.test.slug, l.test.name, l.test.price_cents, JSON.stringify(l.addons), l.declared_amount || '', l.lot || '', l.manufacturer || '');
    });
    run('INSERT INTO order_events (order_id, status, at, note) VALUES (?,?,?,?)', orderId, 'awaiting_payment', at, 'Order placed');
    return get('SELECT * FROM orders WHERE id = ?', orderId);
  });
}

// The laboratory's own number for an order sample (S-XXXXXX), printed on its report as "Sample no.". Random, so
// nothing leads from it back to the order. Every sample gets one when its order is marked received (applyStatus);
// a sample of an order received before that rule gets it the first time it is asked for.
function labNumber(sampleId) {
  const s = get('SELECT lab_no FROM order_samples WHERE id = ?', sampleId);
  if (!s) return '';
  if (s.lab_no) return s.lab_no;
  let no;
  do { no = `S-${randomChars(6)}`; } while (get('SELECT 1 AS x FROM order_samples WHERE lab_no = ?', no));
  run("UPDATE order_samples SET lab_no = ? WHERE id = ? AND lab_no = ''", no, sampleId);
  return get('SELECT lab_no FROM order_samples WHERE id = ?', sampleId).lab_no;
}
// The statuses at which the samples are in the laboratory's hands, or were: from "received" on.
const RECEIVED = FLOW.slice(FLOW.indexOf('received'));

function samplesOf(orderId) {
  return all('SELECT * FROM order_samples WHERE order_id = ? ORDER BY id', orderId).map((s) => {
    let addons = []; try { addons = JSON.parse(s.addons); } catch { /* shown without add-ons */ }
    const cert = get("SELECT public_id, status FROM certificates WHERE sample_id = ? ORDER BY id DESC LIMIT 1", s.id);
    return { ...s, addons, line_cents: s.price_cents + addons.reduce((n, a) => n + a.price_cents, 0), cert };
  });
}
const eventsOf = (orderId) => all('SELECT * FROM order_events WHERE order_id = ? ORDER BY id', orderId);

// Moves an order to a new status and records the timestamped event, without any email. `at` dates the
// event; only the example order passes it, everything else happens now.
function applyStatus(orderId, status, { actor = 'system', ip = '', note = '', reference, carrier, tracking, at = '' } = {}) {
  const order = get('SELECT * FROM orders WHERE id = ?', orderId);
  if (!order) throw new Error('Order not found');
  if (order.status === status) return { order, changed: false };
  if (!allowed(order.status).includes(status)) throw Object.assign(new Error(`An order that is "${LABELS[order.status]}" cannot be moved to "${LABELS[status]}".`), { expose: true, status: 409 });
  const when = at || now();
  tx(() => {
    run('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?', status, when, orderId);
    if (status === 'paid' && reference) run('UPDATE orders SET pay_reference = ? WHERE id = ?', reference, orderId);
    if (status === 'in_transit' && (carrier || tracking)) run('UPDATE orders SET inbound_carrier = ?, inbound_tracking = ? WHERE id = ?', carrier || '', tracking || '', orderId);
    run('INSERT INTO order_events (order_id, status, at, note) VALUES (?,?,?,?)', orderId, status, when, String(note || '').slice(0, 300));
    // the samples are logged in: each gets its laboratory number now (also when "received" was skipped)
    if (RECEIVED.includes(status)) for (const s of all("SELECT id FROM order_samples WHERE order_id = ? AND lab_no = ''", orderId)) labNumber(s.id);
    audit(actor, `order.${status}`, 'order', order.order_no, reference || tracking || note || '', ip);
  });
  return { order: get('SELECT * FROM orders WHERE id = ?', orderId), changed: true };
}

// Moves an order to a new status, records the timestamped event and sends the matching email.
async function setStatus(orderId, status, { notify = true, ...opts } = {}) {
  const { order, changed } = applyStatus(orderId, status, opts);
  if (changed && notify && order.email) await mail.sendOrderEmail(orderId, status);
  return order;
}

// The order number of the example order, while one exists.
const exampleOrderNo = () => { const o = get('SELECT order_no FROM orders WHERE is_demo = 1 ORDER BY id LIMIT 1'); return o ? o.order_no : ''; };

// Called after a certificate is issued: once every sample has one, the order is complete.
async function syncCertificateStatus(orderId, actor = 'system', ip = '') {
  const order = get('SELECT * FROM orders WHERE id = ?', orderId);
  if (!order || ['cancelled', 'refunded', 'awaiting_payment', 'certificate_issued'].includes(order.status)) return order;
  const open = get(`SELECT COUNT(*) AS n FROM order_samples s WHERE s.order_id = ? AND NOT EXISTS (SELECT 1 FROM certificates c WHERE c.sample_id = s.id AND c.status = 'active')`, orderId).n;
  if (open === 0) return setStatus(orderId, 'certificate_issued', { actor, ip, note: 'All reports issued' });
  return order;
}

module.exports = { FLOW, LABELS, STATUSES, RECEIVED, allowed, normalizeOrderNo, createOrder, samplesOf, eventsOf, applyStatus, setStatus, syncCertificateStatus, exampleOrderNo, labNumber };
