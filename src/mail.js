'use strict';
// Transactional email. Every message is stored in the outbox table; it is also sent over SMTP
// when SMTP is configured (Admin > Settings or .env). Without SMTP the message stays readable in the admin.
const nodemailer = require('nodemailer');
const config = require('./config');
const { get, run, now, settings } = require('./db');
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

// The outbox entry of a message. `at` dates it; only the example order passes it.
function record({ to, subject, html, text, kind, orderId = null }, status, error = '', at = '') {
  const info = run('INSERT INTO emails (order_id, kind, to_addr, subject, html, body_text, status, error, created_at) VALUES (?,?,?,?,?,?,?,?,?)', orderId, kind, to, subject, html, text, status, error, at || now());
  return { id: Number(info.lastInsertRowid), status, error };
}
async function deliver({ to, subject, html, text, kind, orderId = null, replyTo }) {
  const S = settings();
  let status = 'stored', error = '';
  const t = transport(S);
  if (t) {
    try { await t.sendMail({ from: fromAddress(S), to, subject, html, text, replyTo }); status = 'sent'; }
    catch (e) { status = 'failed'; error = String(e.message || e).slice(0, 500); console.error('[mail] send failed:', error); }
  }
  return record({ to, subject, html, text, kind, orderId }, status, error);
}

// ---- layout: ink on white with one accent, table-based so every mail client renders it the same ----
const INK = '#0d0f0e', MUTED = '#6b6f68', LINE = '#dfe1da', PAPER = '#f4f5f2', ACCENT = '#3d8957';   // the one accent of the brand
const RED = '#a3271b';                                     // only for a revoked report
const FONT = "'Helvetica Neue',Helvetica,Arial,sans-serif", MONO = "'SFMono-Regular',Consolas,Menlo,monospace";
const { companyLine } = require('./company');
function layout(S, heading, bodyHtml, preheader = '') {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(heading)}</title></head>
<body style="margin:0;background:${PAPER};color:${INK};font-family:${FONT};font-size:15px;line-height:1.55">
<span style="display:none;max-height:0;overflow:hidden">${esc(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PAPER}"><tr><td align="center" style="padding:28px 14px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid ${LINE};border-top:3px solid ${INK}">
<tr><td style="padding:20px 32px;border-bottom:1px solid ${LINE};font-family:${FONT};font-size:19px;font-weight:bold;letter-spacing:-.02em;color:${INK}"><span style="display:inline-block;width:22px;height:22px;line-height:22px;border-radius:6px;background:${ACCENT};color:#ffffff;font-size:14px;text-align:center;vertical-align:1px">&#10003;</span>&nbsp; ${esc(S.brand_name)}</td></tr>
<tr><td style="padding:30px 32px 10px"><h1 style="margin:0 0 16px;font-family:${FONT};font-size:24px;line-height:1.2;letter-spacing:-.02em;font-weight:bold;color:${INK}">${esc(heading)}</h1>${bodyHtml}</td></tr>
<tr><td style="padding:18px 32px 24px;border-top:1px solid ${LINE};background:${PAPER};color:${MUTED};font-size:12px;line-height:1.5">${esc(S.brand_name)} is an independent testing laboratory. We do not sell, manufacture or distribute any compounds.<br>${esc(companyLine(S))}</td></tr>
</table></td></tr></table></body></html>`;
}
const p = (html) => `<p style="margin:0 0 16px">${html}</p>`;
const mono = (s) => `<span style="font-family:${MONO};font-size:14px">${esc(s)}</span>`;
const button = (href, label) => `<p style="margin:22px 0 24px"><a href="${esc(href)}" style="display:inline-block;background:${INK};color:#ffffff;text-decoration:none;padding:13px 22px;border-radius:10px;font-family:${FONT};font-size:15px;font-weight:bold">${esc(label)}</a></p>`;
// The report link and, next to it, the PDF as a direct download.
const reportButtons = (id, label = '') => `<p style="margin:22px 0 24px">${label ? `<span style="display:block;margin:0 0 10px;font-weight:bold">${esc(label)}</span>` : ''}<a href="${esc(reportUrl(id))}" style="display:inline-block;background:${INK};color:#ffffff;text-decoration:none;padding:13px 22px;border-radius:10px;font-family:${FONT};font-size:15px;font-weight:bold;margin:0 8px 8px 0">${esc(`Open report ${id}`)}</a><a href="${esc(pdfUrl(id))}" style="display:inline-block;background:#ffffff;color:${INK};text-decoration:none;padding:12px 20px;border:1px solid ${INK};border-radius:10px;font-family:${FONT};font-size:15px;font-weight:bold;margin:0 0 8px">Download PDF</a></p>`;
// The example order says what it is at the top of every message it stores.
const EXAMPLE_LINE = 'Example order: sample data that shows every step. Not a real customer order.';
const exampleNote = (order) => (order && order.is_demo ? `<p style="margin:0 0 18px;padding:10px 14px;border:1px solid ${INK};border-radius:10px;font-size:13px;font-weight:bold">${esc(EXAMPLE_LINE)}</p>` : '');
const exampleText = (order) => (order && order.is_demo ? `${EXAMPLE_LINE}\n\n` : '');
const exampleSubject = (order, subject) => (order && order.is_demo ? `[Example] ${subject}` : subject);
const boxNote = (text) => `<p style="margin:0 0 18px;padding:10px 14px;border:1px solid ${INK};border-radius:10px;font-size:13px;font-weight:bold">${esc(text)}</p>`;
// A report filled with example values is a sample report wherever it appears, emails included. The example
// order already says what it is at the top, so only a real order gets the extra marking.
const isSampleReport = (publicId) => !!(get('SELECT is_demo FROM certificates WHERE public_id = ?', publicId) || {}).is_demo;
const sampleLine = (ids, total) => (ids.length === total
  ? (total > 1 ? 'These are sample reports: example data, not real measurements of your samples.' : 'This is a sample report: example data, not a real measurement of your sample.')
  : `${ids.join(', ')} ${ids.length > 1 ? 'are sample reports' : 'is a sample report'}: example data, not a real measurement of your sample.`);
const sampleSubject = (subject) => `[Sample report] ${subject}`;
const orderLink = (url, no) => p(`<a href="${esc(url)}" style="color:${INK}">Your order ${esc(no)}</a>`);
const PLACEHOLDER_LINE = 'Test mode. The wallet addresses are placeholders, so nothing can be paid yet.';
// What each sample needs: the requirement stated for its test, and a second vial for variance testing.
function needOf(s) {
  const t = get('SELECT sample_requirement FROM tests WHERE id = ?', s.test_id);
  const variance = s.addons.some((a) => a.slug === 'variance') ? ' Variance testing: add a second vial from the same lot.' : '';
  return `${(t && t.sample_requirement) || 'The amount stated on the test page.'}${variance}`;
}
const kv = (rows) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px;border-top:1px solid ${INK}">${rows.map(([k, v]) => `<tr><td style="padding:9px 12px 9px 0;border-bottom:1px solid ${LINE};color:${MUTED};font-size:13px;width:34%;vertical-align:top">${esc(k)}</td><td style="padding:9px 0;border-bottom:1px solid ${LINE};word-break:break-word">${v}</td></tr>`).join('')}</table>`;
const reportUrl = (id) => `${config.BASE_URL}/verify/${id}`;
const pdfUrl = (id) => `${reportUrl(id)}/certificate.pdf?download=1`;
const site = () => config.BASE_URL.replace(/^https?:\/\//, '');

function samplesTable(order, samples) {
  const rows = samples.map((s) => `<tr><td style="padding:10px 0;border-bottom:1px solid ${LINE}"><b>${esc(s.test_name)}</b>${s.declared_amount ? ` <span style="color:${MUTED}">${esc(s.declared_amount)}</span>` : ''}<br><span style="color:${MUTED};font-size:12px">Sample code ${mono(s.sample_code)}${s.addons.length ? ` · ${s.addons.map((a) => esc(a.name)).join(', ')}` : ''}${s.cert && s.cert.status === 'active' ? ` · <a href="${reportUrl(esc(s.cert.public_id))}" style="color:${INK}">report ${esc(s.cert.public_id)}</a>` : ''}</span></td><td align="right" style="padding:10px 0;border-bottom:1px solid ${LINE};white-space:nowrap;vertical-align:top">${money(s.line_cents)}</td></tr>`).join('');
  const line = (k, v, strong) => `<tr><td style="padding:6px 0;color:${strong ? INK : MUTED}">${k}</td><td align="right" style="padding:6px 0;${strong ? 'font-weight:bold' : ''}">${v}</td></tr>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px;border-top:1px solid ${INK}">${rows}</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 22px">${order.adjust_cents ? line('Subtotal', money(order.subtotal_cents)) + line('Payment matching adjustment', money(order.adjust_cents)) : ''}${line('Total', money(order.total_cents), true)}</table>`;
}
const samplesText = (samples) => samples.map((s) => `- ${s.test_name}${s.declared_amount ? ` (${s.declared_amount})` : ''}, sample code ${s.sample_code}${s.addons.length ? `, with ${s.addons.map((a) => a.name).join(', ')}` : ''}`).join('\n');

// Each block returns the HTML and the same content as plain text.
function paymentBlock(order, S) {
  if (order.pay_method === 'crypto') {
    const test = S.wallets_are_placeholders === '1';
    const network = order.pay_network && order.pay_network !== 'Bitcoin' ? order.pay_network : '';
    return {
      html: (test ? boxNote(PLACEHOLDER_LINE) : '') + p('Send <strong>exactly</strong> the amount below in one transaction. The exact figure is how the payment is matched to your order, so please do not round it.') +
        kv([['Asset', esc(order.pay_asset) + (network ? ` <span style="color:${MUTED}">· ${esc(network)}</span>` : '')], ['Exact amount', mono(`${order.pay_amount} ${order.pay_asset}`)], ['Address', mono(order.pay_address)]]),
      text: `${test ? `${PLACEHOLDER_LINE}\n\n` : ''}Send exactly the amount below in one transaction. The exact figure is how the payment is matched to your order, so please do not round it.\n\nAsset: ${order.pay_asset}${network ? ` · ${network}` : ''}\nExact amount: ${order.pay_amount} ${order.pay_asset}\nAddress: ${order.pay_address}`,
    };
  }
  if (order.pay_method === 'bank') {
    return {
      html: p('Transfer the order total to the account below and quote the order ID as the payment reference.') +
        kv([['Account holder', esc(S.bank_holder)], ['IBAN', mono(S.bank_iban)], ['BIC', mono(S.bank_bic)], ['Amount', mono(money(order.total_cents))], ['Reference', mono(order.order_no)]]),
      text: `Transfer the order total to the account below and quote the order ID as the payment reference.\n\nAccount holder: ${S.bank_holder}\nIBAN: ${S.bank_iban}\nBIC: ${S.bank_bic}\nAmount: ${money(order.total_cents)}\nReference: ${order.order_no}`,
    };
  }
  const line = 'Card payment is completed on the secure payment page. If you have not finished paying, open your order and continue from there.';
  return { html: p(line), text: line };
}
function shippingBlock(order, samples, S) {
  const codes = samples.map((s) => s.sample_code);
  const address = S.lab_address || 'Shipping address coming soon. It is shown on your order page as soon as it is available.';
  return {
    html: p('<b>What to send.</b> Do not reconstitute or open the sample.') + kv(samples.map((s) => [`${s.sample_code} · ${s.test_name}`, esc(needOf(s))])) +
      p(`<b>Label each sample</b> with its sample code: ${codes.map(mono).join(', ')}. Write the code on a piece of tape on the vial, or on the bag it is in. Do not put your name on it.`) +
      p('<b>Pack</b> each vial in padding inside a rigid box or a padded envelope, and add a note with your order ID. Use a tracked service.') +
      kv([['Ship to', esc(address).replace(/\n/g, '<br>')], ['Order ID', mono(order.order_no)]]),
    text: `What to send. Do not reconstitute or open the sample.\n${samples.map((s) => `- ${s.sample_code} (${s.test_name}): ${needOf(s)}`).join('\n')}\n\nLabel each sample with its sample code: ${codes.join(', ')}. Write the code on a piece of tape on the vial, or on the bag it is in. Do not put your name on it.\n\nPack each vial in padding inside a rigid box or a padded envelope, and add a note with your order ID. Use a tracked service.\n\nShip to:\n${address}\n\nOrder ID: ${order.order_no}`,
  };
}

const SUBJECTS = {
  placed: (o) => `Order ${o.order_no} received`,
  paid: (o) => `Payment confirmed for ${o.order_no}: how to send your sample`,
  in_transit: (o) => `${o.order_no}: sample marked as shipped`,
  received: (o) => `${o.order_no}: your sample has arrived`,
  in_analysis: (o) => `${o.order_no}: analysis has started`,
  analysis_complete: (o) => `${o.order_no}: analysis complete`,
  certificate_issued: (o, many) => `${o.order_no}: your test report${many ? 's are' : ' is'} ready`,
  refunded: (o) => `Order ${o.order_no} was refunded`,
  cancelled: (o) => `Order ${o.order_no} was cancelled`,
};

function buildOrderEmail(order, kind) {
  const S = settings();
  const samples = require('./orders').samplesOf(order.id);
  const url = `${config.BASE_URL}/order/${order.order_no}`;
  const no = order.order_no;
  const id = `<strong>${esc(no)}</strong>`;
  const many = samples.length > 1;
  // html and text are built side by side so the plain-text part says the same as the HTML part.
  let heading, html, text, cta = ['Track your order', url], samplesNote = '';
  if (kind === 'placed') {
    heading = 'Order received';
    const pay = paymentBlock(order, S);
    html = p(`Thank you. Order ${id} was placed on ${fmtDate(order.created_at)} and is waiting for payment. Keep the order ID: it is the only thing you need to follow your order.`) + pay.html + samplesTable(order, samples);
    text = `Thank you. Order ${no} was placed on ${fmtDate(order.created_at)} and is waiting for payment. Keep the order ID: it is the only thing you need to follow your order.\n\n${pay.text}\n\nYour order:\n${samplesText(samples)}\nTotal: ${money(order.total_cents)}`;
    cta = ['Open your order', url];
  } else if (kind === 'paid') {
    heading = 'Payment confirmed';
    const ship = shippingBlock(order, samples, S);
    html = p(`We have received your payment for order ${id}. The next step is yours: send us the sample.`) + ship.html;
    text = `We have received your payment for order ${no}. The next step is yours: send us the sample.\n\n${ship.text}`;
    cta = ['Open your order and mark it as shipped', url];
  } else if (kind === 'in_transit') {
    heading = 'Sample on its way';
    const track = order.inbound_tracking ? ` (${order.inbound_carrier || 'tracking'} ${order.inbound_tracking})` : '';
    html = p(`Order ${id} is marked as shipped${order.inbound_tracking ? ` (${esc(order.inbound_carrier || 'tracking')} ${mono(order.inbound_tracking)})` : ''}. You will hear from us when it arrives at the laboratory.`);
    text = `Order ${no} is marked as shipped${track}. You will hear from us when it arrives at the laboratory.`;
  } else if (kind === 'received') {
    heading = 'Sample received';
    html = p(`Your sample for order ${id} has arrived at the laboratory and has been logged against its sample code. Analysis is scheduled.`) + samplesTable(order, samples);
    text = `Your sample for order ${no} has arrived at the laboratory and has been logged against its sample code. Analysis is scheduled.\n\n${samplesText(samples)}`;
  } else if (kind === 'in_analysis') {
    heading = 'Analysis started';
    html = p(`The analysis for order ${id} is now running.`);
    text = `The analysis for order ${no} is now running.`;
  } else if (kind === 'analysis_complete') {
    heading = 'Analysis complete';
    html = p(`All measurements for order ${id} are finished. The results are being reviewed and signed; your test report follows shortly.`);
    text = `All measurements for order ${no} are finished. The results are being reviewed and signed; your test report follows shortly.`;
  } else if (kind === 'certificate_issued') {
    const done = samples.filter((s) => s.cert && s.cert.status === 'active');
    heading = many ? 'Your test reports are ready' : 'Your test report is ready';
    const demo = done.filter((s) => isSampleReport(s.cert.public_id)).map((s) => s.cert.public_id);
    if (demo.length && !order.is_demo) samplesNote = sampleLine(demo, done.length);
    // a report that replaces a revoked one says so, also when it is the report that completes the order
    const replaced = new Map(done.map((s) => [s.id, (get("SELECT r.public_id FROM certificates r JOIN certificates a ON a.sample_id = r.sample_id WHERE a.public_id = ? AND r.id < a.id AND r.status = 'revoked' ORDER BY r.id DESC LIMIT 1", s.cert.public_id) || {}).public_id || '']));
    const mark = (s) => (demo.includes(s.cert.public_id) ? ' (sample report)' : '') + (replaced.get(s.id) ? ` (replaces revoked report ${replaced.get(s.id)})` : '');
    const lead = `The test report${many ? 's' : ''} for order ${no} ${many ? 'have' : 'has'} been published. Each report is digitally signed and has its own report ID: anyone you share it with can check at ${site()}/verify that it is genuine. The PDF${done.length > 1 ? 's' : ''} can be downloaded directly below.`;
    html = (samplesNote ? boxNote(samplesNote) : '') + p(lead.replace(no, id)) + done.map((s) => reportButtons(s.cert.public_id, many || mark(s) ? `${s.test_name}${mark(s)}` : '')).join('') + orderLink(url, no) + samplesTable(order, samples);
    text = `${samplesNote ? `${samplesNote}\n\n` : ''}${lead}\n\n${done.map((s) => `${s.test_name}${mark(s)}: ${reportUrl(s.cert.public_id)}\nPDF: ${pdfUrl(s.cert.public_id)}`).join('\n\n')}`;
    cta = null;
  } else if (kind === 'refunded') {
    heading = 'Order refunded';
    html = p(`Order ${id} has been refunded (${money(order.total_cents)}). Card refunds return to the card; for crypto refunds, reply with the address the funds should go to.`);
    text = `Order ${no} has been refunded (${money(order.total_cents)}). Card refunds return to the card; for crypto refunds, reply with the address the funds should go to.`;
    cta = ['Open your order', url];
  } else {
    heading = 'Order cancelled';
    html = p(`Order ${id} has been cancelled and nothing is due. If you already sent a payment, reply to this message and we will trace it.`);
    text = `Order ${no} has been cancelled and nothing is due. If you already sent a payment, reply to this message and we will trace it.`;
    cta = ['Open your order', url];
  }
  const subject = exampleSubject(order, samplesNote ? sampleSubject(SUBJECTS[kind](order, many)) : SUBJECTS[kind](order, many));
  return {
    subject,
    html: layout(S, heading, exampleNote(order) + html + (cta ? button(cta[1], cta[0]) : ''), subject),
    text: `${heading}\n\n${exampleText(order)}${text}\n\n${cta ? `${cta[0]}: ${cta[1]}` : `Your order: ${url}`}\n\n--\n${S.brand_name} · ${companyLine(S)}\n`,
  };
}

// One report of an order: sent when it is published while other samples are still open, when it replaces a revoked
// report, or when it is corrected.
async function sendReportEmail(orderId, publicId, { revised = false, note = '' } = {}) {
  const order = get('SELECT * FROM orders WHERE id = ?', orderId);
  if (!order || !order.email) return null;
  const S = settings();
  const sample = get('SELECT s.id, s.test_name, s.sample_code, c.id AS cert_id FROM certificates c JOIN order_samples s ON s.id = c.sample_id WHERE c.public_id = ?', publicId);
  const what = sample ? `${sample.test_name} (sample ${sample.sample_code})` : 'your sample';
  const url = reportUrl(publicId);
  // a new report for a sample whose earlier report was revoked replaces that one
  const replaces = !revised && sample ? (get("SELECT public_id FROM certificates WHERE sample_id = ? AND id < ? AND status = 'revoked' ORDER BY id DESC LIMIT 1", sample.id, sample.cert_id) || {}).public_id || '' : '';
  // the other samples of the order that still have no valid report
  const open = !revised && sample ? get("SELECT COUNT(*) AS n FROM order_samples s WHERE s.order_id = ? AND s.id != ? AND NOT EXISTS (SELECT 1 FROM certificates c WHERE c.sample_id = s.id AND c.status = 'active')", order.id, sample.id).n : 0;
  const heading = revised ? 'Your test report was corrected' : replaces ? 'A replacement test report is ready' : 'A test report is ready';
  const demo = !order.is_demo && isSampleReport(publicId) ? sampleLine([publicId], 1) : '';
  const plain = revised ? `${order.order_no}: report ${publicId} was corrected` : `${order.order_no}: the ${replaces ? 'replacement ' : ''}report for ${sample ? sample.test_name : 'your sample'} is ready`;
  const subject = exampleSubject(order, demo ? sampleSubject(plain) : plain);
  const orderUrl = `${config.BASE_URL}/order/${order.order_no}`;
  const follow = open === 1 ? ' The report for the other sample of this order follows when it is completed.' : open > 1 ? ' The reports for the other samples of this order follow as they are completed.' : '';
  const lead = revised
    ? `The test report for ${what} of order ${order.order_no} has been corrected. The earlier version stays on record; the report page shows the current revision and what was changed.${note ? ` Correction: ${note}` : ''}`
    : `The test report for ${what} of order ${order.order_no} has been published.${replaces ? ` It replaces report ${replaces}, which was revoked and must not be relied on.` : ''} It is digitally signed: anyone you share it with can check at ${site()}/verify that it is genuine.${follow}`;
  return deliver({
    to: order.email, subject, kind: revised ? 'report_revised' : 'report_ready', orderId: order.id,
    html: layout(S, heading, exampleNote(order) + (demo ? boxNote(demo) : '') + p(esc(lead)) + kv([['Report ID', mono(publicId)], ...(replaces ? [['Replaces', `${mono(replaces)} (revoked)`]] : []), ['Order', mono(order.order_no)]]) + reportButtons(publicId) + orderLink(orderUrl, order.order_no), subject),
    text: `${heading}\n\n${exampleText(order)}${demo ? `${demo}\n\n` : ''}${lead}\n\nReport: ${url}\nPDF: ${pdfUrl(publicId)}\nYour order: ${orderUrl}\n\n--\n${S.brand_name} · ${companyLine(S)}\n`,
  });
}

// A published report of an order was revoked: the customer hears why, and that it must not be relied on.
async function sendRevokedEmail(orderId, publicId, reason = '') {
  const order = get('SELECT * FROM orders WHERE id = ?', orderId);
  if (!order || !order.email) return null;
  const S = settings();
  const cert = get('SELECT revoked_at FROM certificates WHERE public_id = ?', publicId) || {};
  const sample = get('SELECT s.test_name, s.sample_code FROM certificates c JOIN order_samples s ON s.id = c.sample_id WHERE c.public_id = ?', publicId);
  const what = sample ? `${sample.test_name} (sample ${sample.sample_code})` : 'your sample';
  const why = String(reason || '').trim().replace(/\.+$/, '');
  const heading = 'A test report was revoked';
  const demo = !order.is_demo && isSampleReport(publicId) ? sampleLine([publicId], 1) : '';
  const plain = `${order.order_no}: report ${publicId} was revoked`;
  const subject = exampleSubject(order, demo ? sampleSubject(plain) : plain);
  const url = reportUrl(publicId), orderUrl = `${config.BASE_URL}/order/${order.order_no}`;
  const lead = `The test report for ${what} of order ${order.order_no} has been revoked. It is no longer valid and must not be relied on. The report stays reachable under its ID and is marked as revoked there, with the reason.`;
  const after = 'If a new report is issued for this sample, it appears on your order page. If you have a question about the revocation, reply to this message.';
  const when = cert.revoked_at ? fmtDate(cert.revoked_at) : '';
  return deliver({
    to: order.email, subject, kind: 'report_revoked', orderId: order.id,
    html: layout(S, heading, exampleNote(order) + (demo ? boxNote(demo) : '') + p(esc(lead)) +
      kv([['Report ID', mono(publicId)], ['Status', `<b style="color:${RED}">Revoked${when ? ` on ${esc(when)}` : ''}</b>`], ...(why ? [['Reason', `${esc(why)}.`]] : []), ['Order', mono(order.order_no)]]) +
      p(esc(after)) + button(url, `Open report ${publicId}`) + orderLink(orderUrl, order.order_no), subject),
    text: `${heading}\n\n${exampleText(order)}${demo ? `${demo}\n\n` : ''}${lead}\n\nReport ID: ${publicId}\nStatus: Revoked${when ? ` on ${when}` : ''}\n${why ? `Reason: ${why}.\n` : ''}Order: ${order.order_no}\n\n${after}\n\nReport: ${url}\nYour order: ${orderUrl}\n\n--\n${S.brand_name} · ${companyLine(S)}\n`,
  });
}

async function sendOrderEmail(orderId, kind) {
  const order = get('SELECT * FROM orders WHERE id = ?', orderId);
  if (!order || !order.email || !SUBJECTS[kind]) return null;
  const m = buildOrderEmail(order, kind);
  return deliver({ to: order.email, subject: m.subject, html: m.html, text: m.text, kind, orderId: order.id });
}

// The same message, written to the outbox only and never sent: the emails of the example order, dated `at`.
function storeOrderEmail(orderId, kind, at = '') {
  const order = get('SELECT * FROM orders WHERE id = ?', orderId);
  if (!order || !order.email || !SUBJECTS[kind]) return null;
  const m = buildOrderEmail(order, kind);
  return record({ to: order.email, subject: m.subject, html: m.html, text: m.text, kind, orderId: order.id }, 'stored', '', at);
}

async function sendContact(form) {
  const S = settings();
  const to = S.contact_email || fromAddress(S).replace(/^.*<|>$/g, '');
  const body = kv([['From', `${esc(form.name)} &lt;${esc(form.email)}&gt;`], ['Order', esc(form.order_no || 'n/a')]]) + p(esc(form.message).replace(/\n/g, '<br>'));
  return deliver({ to, subject: `Contact form: ${form.name}`, html: layout(S, 'New message', body), text: `${form.name} <${form.email}>\nOrder: ${form.order_no || 'n/a'}\n\n${form.message}`, kind: 'contact', replyTo: form.email });
}

async function sendTest(to) {
  const S = settings();
  return deliver({ to, subject: `${S.brand_name} mail test`, html: layout(S, 'Mail is working', p('This message confirms that outgoing mail is configured correctly.')), text: `Mail is working\n\nThis message confirms that outgoing mail is configured correctly.\n\n--\n${S.brand_name} · ${companyLine(S)}\n`, kind: 'test' });
}

// Re-sends a stored message unchanged.
async function resend(emailId) {
  const e = get('SELECT * FROM emails WHERE id = ?', emailId);
  if (!e) return null;
  return deliver({ to: e.to_addr, subject: e.subject, html: e.html, text: e.body_text, kind: e.kind, orderId: e.order_id });
}

module.exports = { sendOrderEmail, storeOrderEmail, sendReportEmail, sendRevokedEmail, sendContact, sendTest, resend, deliver, buildOrderEmail, layout, button, MUTED, ORDER_EMAIL_KINDS: Object.keys(SUBJECTS) };
