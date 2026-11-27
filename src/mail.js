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

// ---- layout (light, table-based: mail clients do not render the site's dark console reliably) ----
const INK = '#0b0f0e', MUTED = '#5d6b66', LINE = '#d9dedb', PAPER = '#f1f3f1', SIG = '#e2470f';
function layout(S, heading, bodyHtml, preheader = '') {
  const company = S.company_name ? [S.company_name, S.company_address, S.company_reg && `Reg. ${S.company_reg}`].filter(Boolean).map(esc).join(' · ') : 'Company details coming soon';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(heading)}</title></head>
<body style="margin:0;background:${PAPER};color:${INK};font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55">
<span style="display:none;max-height:0;overflow:hidden">${esc(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PAPER}"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid ${LINE}">
<tr><td style="padding:22px 34px;background:${INK};color:#ffffff;font-family:Helvetica,Arial,sans-serif;font-size:17px;font-weight:bold;letter-spacing:.14em;text-transform:uppercase"><span style="color:${SIG}">&#9632;</span>&nbsp; ${esc(S.brand_name)}</td></tr>
<tr><td style="padding:34px 34px 12px"><h1 style="margin:0 0 18px;font-family:Helvetica,Arial,sans-serif;font-size:26px;line-height:1.15;letter-spacing:-.01em;text-transform:uppercase">${esc(heading)}</h1>${bodyHtml}</td></tr>
<tr><td style="padding:20px 34px 26px;border-top:1px solid ${LINE};color:${MUTED};font-size:12px;line-height:1.5">Independent analytical testing. We sell no peptides or other substances.<br>${company}</td></tr>
</table></td></tr></table></body></html>`;
}
const p = (html) => `<p style="margin:0 0 16px">${html}</p>`;
const mono = (s) => `<span style="font-family:'SFMono-Regular',Consolas,Menlo,monospace;font-size:14px">${esc(s)}</span>`;
const button = (href, label) => `<p style="margin:22px 0 24px"><a href="${esc(href)}" style="display:inline-block;background:${SIG};color:#000000;text-decoration:none;padding:13px 22px;font-family:'SFMono-Regular',Consolas,Menlo,monospace;font-size:13px;letter-spacing:.1em;text-transform:uppercase">${esc(label)}</a></p>`;
const kv = (rows) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px;border-top:2px solid ${INK}">${rows.map(([k, v]) => `<tr><td style="padding:9px 0;border-bottom:1px solid ${LINE};color:${MUTED};font-size:11px;letter-spacing:.1em;text-transform:uppercase;width:36%;vertical-align:top">${esc(k)}</td><td style="padding:9px 0;border-bottom:1px solid ${LINE};word-break:break-all">${v}</td></tr>`).join('')}</table>`;

function samplesTable(order, samples) {
  const rows = samples.map((s) => `<tr><td style="padding:10px 0;border-bottom:1px solid ${LINE}"><b>${esc(s.test_name)}</b>${s.declared_amount ? ` <span style="color:${MUTED}">${esc(s.declared_amount)}</span>` : ''}<br><span style="color:${MUTED};font-size:12px">Sample code ${mono(s.sample_code)}${s.addons.length ? ` · ${s.addons.map((a) => esc(a.name)).join(', ')}` : ''}${s.cert ? ` · <a href="${config.BASE_URL}/verify/${esc(s.cert.public_id)}" style="color:${SIG}">certificate ${esc(s.cert.public_id)}</a>` : ''}</span></td><td align="right" style="padding:10px 0;border-bottom:1px solid ${LINE};white-space:nowrap;vertical-align:top">${money(s.line_cents)}</td></tr>`).join('');
  const line = (k, v, strong) => `<tr><td style="padding:6px 0;color:${strong ? INK : MUTED}">${k}</td><td align="right" style="padding:6px 0;${strong ? 'font-weight:bold' : ''}">${v}</td></tr>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px;border-top:2px solid ${INK}">${rows}</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 22px">${order.adjust_cents ? line('Subtotal', money(order.subtotal_cents)) + line('Payment matching adjustment', money(order.adjust_cents)) : ''}${line('Total', money(order.total_cents), true)}</table>`;
}
function paymentBlock(order, S) {
  if (order.pay_method === 'crypto') {
    return p('Send <strong>exactly</strong> the amount below in one transaction. The exact figure is how the payment is matched to your order, so please do not round it.') +
      kv([['Asset', esc(order.pay_asset) + (order.pay_network ? ` <span style="color:${MUTED}">(${esc(order.pay_network)})</span>` : '')], ['Exact amount', mono(`${order.pay_amount} ${order.pay_asset}`)], ['Address', mono(order.pay_address)]]);
  }
  if (order.pay_method === 'bank') {
    return p('Transfer the order total to the account below and quote the order ID as the payment reference.') +
      kv([['Account holder', esc(S.bank_holder)], ['IBAN', mono(S.bank_iban)], ['BIC', mono(S.bank_bic)], ['Amount', mono(money(order.total_cents))], ['Reference', mono(order.order_no)]]);
  }
  return p('Card payment is completed on the secure payment page. If you have not finished paying, open your order and continue from there.');
}
function shippingBlock(order, samples, S) {
  return p('<b>What to send.</b> One sealed, unopened vial per sample (or the amount stated for the test). Do not reconstitute.') +
    p(`<b>Label each sample</b> with its sample code: ${samples.map((s) => mono(s.sample_code)).join(', ')}. Write the code on a piece of tape on the vial, or on the bag it is in. Do not put your name on it.`) +
    p('<b>Pack</b> the vial upright in padding inside a rigid box, and put a note with your order ID in the box. Use a tracked service.') +
    kv([['Ship to', S.lab_address ? esc(S.lab_address).replace(/\n/g, '<br>') : 'Shipping address coming soon. It is shown on your order page as soon as it is available.'], ['Order ID', mono(order.order_no)]]);
}

const SUBJECTS = {
  placed: (o) => `Order ${o.order_no} received`,
  paid: (o) => `Payment confirmed for ${o.order_no}: how to send your sample`,
  in_transit: (o) => `${o.order_no}: sample marked as shipped`,
  received: (o) => `${o.order_no}: your sample has arrived`,
  in_analysis: (o) => `${o.order_no}: analysis has started`,
  analysis_complete: (o) => `${o.order_no}: analysis complete`,
  certificate_issued: (o) => `${o.order_no}: your certificate is ready`,
  refunded: (o) => `Order ${o.order_no} was refunded`,
  cancelled: (o) => `Order ${o.order_no} was cancelled`,
};

function buildOrderEmail(order, kind) {
  const S = settings();
  const samples = require('./orders').samplesOf(order.id);
  const url = `${config.BASE_URL}/order/${order.order_no}`;
  const id = `<strong>${esc(order.order_no)}</strong>`;
  let heading, body;
  if (kind === 'placed') {
    heading = 'Order received';
    body = p(`Thank you. Order ${id} was placed on ${fmtDate(order.created_at)} and is waiting for payment. Keep the order ID: it is the only thing you need to follow your order.`) + paymentBlock(order, S) + samplesTable(order, samples) + button(url, 'Open order');
  } else if (kind === 'paid') {
    heading = 'Payment confirmed';
    body = p(`We have received your payment for order ${id}. The next step is yours: send us the sample.`) + shippingBlock(order, samples, S) + button(url, 'Open order and mark as shipped');
  } else if (kind === 'in_transit') {
    heading = 'Sample on its way';
    body = p(`Order ${id} is marked as shipped${order.inbound_tracking ? ` (${esc(order.inbound_carrier || 'tracking')} ${mono(order.inbound_tracking)})` : ''}. You will hear from us when it arrives at the laboratory.`) + button(url, 'Track order');
  } else if (kind === 'received') {
    heading = 'Sample received';
    body = p(`Your sample for order ${id} has arrived at the laboratory and has been logged against its sample code. Analysis is scheduled.`) + samplesTable(order, samples) + button(url, 'Track order');
  } else if (kind === 'in_analysis') {
    heading = 'Analysis started';
    body = p(`The analysis for order ${id} is now running.`) + button(url, 'Track order');
  } else if (kind === 'analysis_complete') {
    heading = 'Analysis complete';
    body = p(`All measurements for order ${id} are finished. The results are being reviewed and signed; the certificate follows shortly.`) + button(url, 'Track order');
  } else if (kind === 'certificate_issued') {
    heading = 'Your certificate is ready';
    body = p(`The certificate${samples.length > 1 ? 's' : ''} for order ${id} ${samples.length > 1 ? 'have' : 'has'} been issued. Each one is a signed record with its own ID and can be checked by anyone at ${esc(config.BASE_URL.replace(/^https?:\/\//, ''))}/verify.`) +
      samples.filter((s) => s.cert).map((s) => button(`${config.BASE_URL}/verify/${s.cert.public_id}`, `Open ${s.cert.public_id}`)).join('') + samplesTable(order, samples);
  } else if (kind === 'refunded') {
    heading = 'Order refunded';
    body = p(`Order ${id} has been refunded (${money(order.total_cents)}). Card refunds return to the card; for crypto refunds, reply with the address the funds should go to.`) + button(url, 'Open order');
  } else {
    heading = 'Order cancelled';
    body = p(`Order ${id} has been cancelled and nothing is due. If you already sent a payment, reply to this message and we will trace it.`) + button(url, 'Open order');
  }
  const subject = SUBJECTS[kind](order);
  return { subject, html: layout(S, heading, body, subject), text: `${subject}\n\nOrder page: ${url}\n` };
}

async function sendOrderEmail(orderId, kind) {
  const order = get('SELECT * FROM orders WHERE id = ?', orderId);
  if (!order || !order.email || !SUBJECTS[kind]) return null;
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
