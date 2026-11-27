'use strict';
// Transactional email. Every message is stored in the outbox table; it is also sent over SMTP
// when SMTP is configured (Admin > Settings or .env). Without SMTP the message stays readable in the admin.
const nodemailer = require('nodemailer');
const config = require('./config');
const { get, all, run, now, settings } = require('./db');
const { money, fmtDate } = require('./util');

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function transport(S) {
  if (!S.smtp_host) return null;
  const port = parseInt(S.smtp_port, 10) || 587;
  return nodemailer.createTransport({
    host: S.smtp_host, port, secure: S.smtp_secure === '1' || port === 465,
    auth: S.smtp_user ? { user: S.smtp_user, pass: S.smtp_pass } : undefined,
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000,
    tls: process.env.SMTP_ALLOW_SELF_SIGNED === '1' ? { rejectUnauthorized: false } : undefined,
  });
}
const fromAddress = (S) => S.mail_from || (S.contact_email ? `${S.brand_name} <${S.contact_email}>` : `${S.brand_name} <no-reply@${config.DOMAIN || 'localhost'}>`);

async function deliver({ to, subject, html, text, kind, orderId = null, replyTo }) {
  const S = settings();
  let status = 'stored', error = '';
  const t = transport(S);
  if (t) {
    try { await t.sendMail({ from: fromAddress(S), to, subject, html, text, replyTo }); status = 'sent'; }
    catch (e) { status = 'failed'; error = String(e.message || e).slice(0, 500); console.error('[mail] send failed:', error); }
  }
  const info = run('INSERT INTO emails (order_id, kind, to_addr, subject, html, body_text, status, error, created_at) VALUES (?,?,?,?,?,?,?,?,?)', orderId, kind, to, subject, html, text, status, error, now());
  return { id: Number(info.lastInsertRowid), status, error };
}

// ---- layout -------------------------------------------------------------------------------
const INK = '#14110f', MUTED = '#6b655c', LINE = '#ddd7ca', PAPER = '#f4f1e9', ACCENT = '#0e5c56';
function layout(S, heading, bodyHtml, preheader = '') {
  const company = S.company_name ? [S.company_name, S.company_address, S.company_reg && `Reg. ${S.company_reg}`].filter(Boolean).map(esc).join(' · ') : 'Company details coming soon';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(heading)}</title></head>
<body style="margin:0;background:${PAPER};color:${INK};font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55">
<span style="display:none;max-height:0;overflow:hidden">${esc(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PAPER}"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fbf9f4;border:1px solid ${LINE}">
<tr><td style="padding:28px 36px 20px;border-bottom:1px solid ${INK}"><span style="font-family:Georgia,'Times New Roman',serif;font-size:26px;letter-spacing:-.01em">${esc(S.brand_name)}</span></td></tr>
<tr><td style="padding:32px 36px 12px"><h1 style="margin:0 0 18px;font-family:Georgia,'Times New Roman',serif;font-weight:400;font-size:30px;line-height:1.15">${esc(heading)}</h1>${bodyHtml}</td></tr>
<tr><td style="padding:22px 36px 28px;border-top:1px solid ${LINE};color:${MUTED};font-size:12px;line-height:1.5">All products are supplied for laboratory research use only. Not for human or veterinary use.<br>${company}</td></tr>
</table></td></tr></table></body></html>`;
}
const p = (html) => `<p style="margin:0 0 16px">${html}</p>`;
const mono = (s) => `<span style="font-family:'SFMono-Regular',Consolas,Menlo,monospace;font-size:14px">${esc(s)}</span>`;
const button = (href, label) => `<p style="margin:22px 0 24px"><a href="${esc(href)}" style="display:inline-block;background:${INK};color:#fbf9f4;text-decoration:none;padding:13px 22px;font-size:14px;letter-spacing:.02em">${esc(label)}</a></p>`;
const kv = (rows) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px;border-top:1px solid ${INK}">${rows.map(([k, v]) => `<tr><td style="padding:9px 0;border-bottom:1px solid ${LINE};color:${MUTED};font-size:12px;letter-spacing:.06em;text-transform:uppercase;width:38%;vertical-align:top">${esc(k)}</td><td style="padding:9px 0;border-bottom:1px solid ${LINE};word-break:break-all">${v}</td></tr>`).join('')}</table>`;

function itemsTable(order, items) {
  const rows = items.map((i) => `<tr><td style="padding:10px 0;border-bottom:1px solid ${LINE}">${esc(i.product_name)} <span style="color:${MUTED}">${esc(i.variant_label)}</span>${i.batch_no ? `<br><span style="color:${MUTED};font-size:12px">Batch ${esc(i.batch_no)}${i.cert_id ? ` · <a href="${config.BASE_URL}/verify/${esc(i.cert_id)}" style="color:${ACCENT}">certificate ${esc(i.cert_id)}</a>` : ''}</span>` : ''}</td><td align="right" style="padding:10px 0;border-bottom:1px solid ${LINE};white-space:nowrap;vertical-align:top">${i.qty} × ${money(i.unit_cents)}</td></tr>`).join('');
  const line = (k, v, strong) => `<tr><td style="padding:6px 0;color:${strong ? INK : MUTED}">${k}</td><td align="right" style="padding:6px 0;${strong ? 'font-weight:bold' : ''}">${v}</td></tr>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px;border-top:1px solid ${INK}">${rows}</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 22px">${line('Subtotal', money(order.subtotal_cents))}${line('Shipping', order.shipping_cents ? money(order.shipping_cents) : 'Free')}${order.adjust_cents ? line('Payment matching adjustment', money(order.adjust_cents)) : ''}${line('Total', money(order.total_cents), true)}</table>`;
}
function paymentBlock(order, S) {
  if (order.pay_method === 'crypto') {
    return p(`Send <strong>exactly</strong> the amount below. The exact figure is how we match your payment to this order, so please do not round it.`) +
      kv([['Asset', esc(order.pay_asset) + (order.pay_network ? ` <span style="color:${MUTED}">(${esc(order.pay_network)})</span>` : '')], ['Exact amount', mono(`${order.pay_amount} ${order.pay_asset}`)], ['Address', mono(order.pay_address)]]);
  }
  if (order.pay_method === 'bank') {
    return p('Transfer the order total to the account below and quote the payment reference exactly.') +
      kv([['Account holder', esc(S.bank_holder)], ['IBAN', mono(S.bank_iban)], ['BIC', mono(S.bank_bic)], ['Bank', esc(S.bank_name)], ['Amount', mono(money(order.total_cents))], ['Reference', mono(order.order_no)]]);
  }
  return p('Card payment is completed on the secure payment page. If you have not finished paying, use the button below to continue.');
}
function textVersion(heading, lines) { return [heading, '', ...lines].join('\n'); }

const SUBJECTS = {
  placed: (o) => `Order ${o.order_no} received`,
  paid: (o) => `Payment received for order ${o.order_no}`,
  packed: (o) => `Order ${o.order_no} is packed`,
  shipped: (o) => `Order ${o.order_no} has shipped`,
  completed: (o) => `Order ${o.order_no} is complete`,
  refunded: (o) => `Order ${o.order_no} was refunded`,
  cancelled: (o) => `Order ${o.order_no} was cancelled`,
};

function buildOrderEmail(order, kind) {
  const S = settings();
  const items = all('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', order.id);
  const url = `${config.BASE_URL}/order/${order.token}`;
  const first = esc(order.name.split(/\s+/)[0]);
  let heading, body, text;
  if (kind === 'placed') {
    heading = order.status === 'pending' ? 'We have your order' : 'Order confirmed';
    body = p(`Hello ${first}, thank you. Order <strong>${esc(order.order_no)}</strong> was placed on ${fmtDate(order.created_at)}${order.status === 'pending' ? ' and is waiting for payment' : ''}.`) +
      (order.status === 'pending' ? paymentBlock(order, S) : '') + itemsTable(order, items) + button(url, order.status === 'pending' ? 'View order and payment details' : 'View order') +
      p(`<span style="color:${MUTED}">Ships to: ${esc([order.name, order.address1, order.address2, `${order.postal} ${order.city}`, order.region, order.country].filter(Boolean).join(', '))}</span>`);
    text = textVersion(`Order ${order.order_no} received`, [`Total: ${money(order.total_cents)}`, order.pay_method === 'crypto' ? `Send exactly ${order.pay_amount} ${order.pay_asset} to ${order.pay_address}${order.pay_network ? ` (${order.pay_network})` : ''}` : '', `Order page: ${url}`]);
  } else if (kind === 'paid') {
    heading = 'Payment received';
    body = p(`Hello ${first}, we have received your payment for order <strong>${esc(order.order_no)}</strong>. It now moves to packing; you will get another message with tracking details when it ships.`) + itemsTable(order, items) + button(url, 'View order');
    text = textVersion(`Payment received for order ${order.order_no}`, [`Order page: ${url}`]);
  } else if (kind === 'packed') {
    heading = 'Your order is packed';
    body = p(`Hello ${first}, order <strong>${esc(order.order_no)}</strong> has been picked, checked against its batch records and packed. It will be handed to the carrier shortly.`) + button(url, 'View order');
    text = textVersion(`Order ${order.order_no} is packed`, [`Order page: ${url}`]);
  } else if (kind === 'shipped') {
    heading = 'Your order has shipped';
    body = p(`Hello ${first}, order <strong>${esc(order.order_no)}</strong> is on its way.`) +
      (order.tracking_no ? kv([['Carrier', esc(order.tracking_carrier || 'Carrier')], ['Tracking number', mono(order.tracking_no)]]) : '') + itemsTable(order, items) + button(url, 'View order') +
      p(`<span style="color:${MUTED}">Every vial in this shipment carries its batch number. The certificate for each batch is linked above and can be checked at ${esc(config.BASE_URL.replace(/^https?:\/\//, ''))}/verify.</span>`);
    text = textVersion(`Order ${order.order_no} has shipped`, [order.tracking_no ? `Tracking: ${order.tracking_carrier} ${order.tracking_no}` : '', `Order page: ${url}`]);
  } else if (kind === 'completed') {
    heading = 'Order complete';
    body = p(`Hello ${first}, order <strong>${esc(order.order_no)}</strong> is marked as delivered and complete. The batch certificates for your items stay available on the order page.`) + button(url, 'View order');
    text = textVersion(`Order ${order.order_no} is complete`, [`Order page: ${url}`]);
  } else if (kind === 'refunded') {
    heading = 'Your order was refunded';
    body = p(`Hello ${first}, order <strong>${esc(order.order_no)}</strong> has been refunded in full (${money(order.total_cents)}). Refunds are returned through the original payment method; crypto refunds are sent to the address you confirm with us by email.`) + button(url, 'View order');
    text = textVersion(`Order ${order.order_no} was refunded`, [`Order page: ${url}`]);
  } else {
    heading = 'Your order was cancelled';
    body = p(`Hello ${first}, order <strong>${esc(order.order_no)}</strong> has been cancelled and nothing further is due. If you already sent a payment, reply to this message and we will trace it.`) + button(url, 'View order');
    text = textVersion(`Order ${order.order_no} was cancelled`, [`Order page: ${url}`]);
  }
  return { subject: SUBJECTS[kind](order), html: layout(S, heading, body, SUBJECTS[kind](order)), text };
}

async function sendOrderEmail(orderId, kind) {
  const order = get('SELECT * FROM orders WHERE id = ?', orderId);
  if (!order || !SUBJECTS[kind]) return null;
  const m = buildOrderEmail(order, kind);
  return deliver({ to: order.email, subject: m.subject, html: m.html, text: m.text, kind, orderId: order.id });
}

async function sendContact(form) {
  const S = settings();
  const to = S.contact_email || fromAddress(S).replace(/^.*<|>$/g, '');
  const body = kv([['From', `${esc(form.name)} &lt;${esc(form.email)}&gt;`], ['Order', esc(form.order_no || 'n/a')]]) + p(esc(form.message).replace(/\n/g, '<br>'));
  return deliver({ to, subject: `Contact form: ${form.name}`, html: layout(S, 'New message', body), text: `${form.name} <${form.email}>\nOrder: ${form.order_no || 'n/a'}\n\n${form.message}`, kind: 'contact', replyTo: form.email });
}

async function sendTest(to) {
  const S = settings();
  return deliver({ to, subject: `${S.brand_name} mail test`, html: layout(S, 'Mail is working', p('This message confirms that outgoing mail is configured correctly.')), text: 'Outgoing mail is configured correctly.', kind: 'test' });
}

// Re-sends a stored message unchanged.
async function resend(emailId) {
  const e = get('SELECT * FROM emails WHERE id = ?', emailId);
  if (!e) return null;
  return deliver({ to: e.to_addr, subject: e.subject, html: e.html, text: e.body_text, kind: e.kind, orderId: e.order_id });
}

module.exports = { sendOrderEmail, sendContact, sendTest, resend, deliver, buildOrderEmail, ORDER_EMAIL_KINDS: Object.keys(SUBJECTS) };
