'use strict';
// Customer accounts. An account is optional: every order also works with its order ID alone.
// This module holds the logic (users, tokens, two-factor codes, emails, the read models of the account
// area); src/routes/account.js is the thin HTTP layer on top of it.
const crypto = require('crypto');
const config = require('./config');
const { get, all, run, tx, now, settings } = require('./db');
const util = require('./util');
const mail = require('./mail');
const orders = require('./orders');
const store = require('./store');
const certs = require('./certs');

const PASSWORD_MIN = 10;
const PASSWORD_MAX = 200;                       // scrypt input is bounded so a huge body cannot stall the process
const RESET_MS = 60 * 60 * 1000;                // reset links: one hour, single use
const VERIFY_MS = 24 * 60 * 60 * 1000;          // confirmation links: one day, single use

// ---- input ---------------------------------------------------------------------------------
const normEmail = (v) => String(v || '').trim().toLowerCase().slice(0, 160);
const validEmail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && e.length <= 160;
const cleanName = (v) => String(v || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
function passwordProblem(pw) {
  if (pw.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (pw.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  return '';
}
function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
// Only paths on this site may be used as a return address after sign-in.
function localPath(v) {
  const s = String(v || '');
  if (!/^\/[A-Za-z0-9\-._~/?&=%+]*$/.test(s) || s.length > 300 || s.startsWith('//')) return '';
  if (/^\/(signin|signup|signout|forgot|reset)(\/|\?|$)/.test(s)) return '';
  return s;
}

// A counter per key inside a time window. blocked() only looks, hit() counts: that way a limit can count
// failures only (sign-in) or every attempt (sign-up, reset mail).
function limiter(max, windowMs) {
  const hits = new Map();
  const live = (key) => {
    const e = hits.get(key);
    if (e && Date.now() > e.reset) { hits.delete(key); return null; }
    return e || null;
  };
  return {
    blocked: (key) => { const e = live(key); return !!e && e.n >= max; },
    hit: (key) => {
      const e = live(key);
      if (e) e.n += 1; else hits.set(key, { n: 1, reset: Date.now() + windowMs });
      if (hits.size > 5000) for (const k of hits.keys()) live(k);
    },
    clear: (key) => { hits.delete(key); },
  };
}

// ---- users ---------------------------------------------------------------------------------
const byId = (id) => get('SELECT * FROM users WHERE id = ?', id) || null;
const byEmail = (email) => (email ? get('SELECT * FROM users WHERE email = ?', email) || null : null);
// A session carries this stamp. It changes with the password, so a new password ends every older session.
const stamp = (user) => util.sha256(`session:${user.id}:${user.password_hash}`).slice(0, 20);

function createUser({ email, name, password }) {
  const info = run('INSERT INTO users (email, name, password_hash, created_at) VALUES (?,?,?,?)', email, cleanName(name), util.hashPassword(password), now());
  return byId(Number(info.lastInsertRowid));
}
// Always costs one scrypt run, whether or not the address is registered.
const DUMMY_HASH = util.hashPassword(util.token(18));
function authenticate(email, password) {
  const user = byEmail(email);
  const ok = util.checkPassword(String(password).slice(0, PASSWORD_MAX + 1), user ? user.password_hash : DUMMY_HASH);
  return user && ok ? user : null;
}
const passwordOk = (user, password) => util.checkPassword(String(password || '').slice(0, PASSWORD_MAX + 1), user.password_hash);
const touchLogin = (user) => run('UPDATE users SET last_login_at = ? WHERE id = ?', now(), user.id);

function setPassword(user, password) {
  run("UPDATE users SET password_hash = ?, reset_token_hash = '', reset_expires = '' WHERE id = ?", util.hashPassword(password), user.id);
  return byId(user.id);
}
const setName = (user, name) => run('UPDATE users SET name = ? WHERE id = ?', cleanName(name), user.id);

// Removes the account and the account mails kept in the outbox. Its orders stay as they are and remain
// reachable by their order ID.
function deleteUser(user) {
  tx(() => {
    run('UPDATE orders SET user_id = NULL WHERE user_id = ?', user.id);
    run("DELETE FROM emails WHERE order_id IS NULL AND kind LIKE 'account!_%' ESCAPE '!' AND (user_id = ? OR to_addr IN (?, ?))", user.id, user.email, user.pending_email || user.email);
    run('DELETE FROM users WHERE id = ?', user.id);
  });
}

// ---- tokens (only the SHA-256 of a token is stored) -----------------------------------------
function issueReset(user) {
  const token = util.token(32);
  run('UPDATE users SET reset_token_hash = ?, reset_expires = ? WHERE id = ?', util.sha256(token), new Date(Date.now() + RESET_MS).toISOString(), user.id);
  return token;
}
function byResetToken(token) {
  const t = String(token || '');
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(t)) return null;
  const hash = util.sha256(t);
  const user = get("SELECT * FROM users WHERE reset_token_hash = ? AND reset_token_hash != ''", hash);
  if (!user || !safeEqual(user.reset_token_hash, hash) || !user.reset_expires || new Date(user.reset_expires).getTime() < Date.now()) return null;
  return user;
}
// A reset link arrived in the mailbox, so using it also proves the address.
function resetPassword(user, password) {
  setPassword(user, password);
  run('UPDATE users SET email_verified = 1 WHERE id = ?', user.id);
  if (!user.pending_email) run("UPDATE users SET verify_token_hash = '', verify_expires = '' WHERE id = ?", user.id);
  return byId(user.id);
}

function issueVerify(user) {
  const token = util.token(32);
  run('UPDATE users SET verify_token_hash = ?, verify_expires = ? WHERE id = ?', util.sha256(token), new Date(Date.now() + VERIFY_MS).toISOString(), user.id);
  return token;
}
function byVerifyToken(token) {
  const t = String(token || '');
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(t)) return null;
  const hash = util.sha256(t);
  const user = get("SELECT * FROM users WHERE verify_token_hash = ? AND verify_token_hash != ''", hash);
  if (!user || !safeEqual(user.verify_token_hash, hash) || !user.verify_expires || new Date(user.verify_expires).getTime() < Date.now()) return null;
  return user;
}
// Confirms the address the link was sent to: the pending new address if there is one, else the current one.
function confirmEmail(user) {
  const target = user.pending_email || user.email;
  if (user.pending_email && get('SELECT 1 AS x FROM users WHERE email = ? AND id != ?', user.pending_email, user.id)) {
    run("UPDATE users SET pending_email = '', verify_token_hash = '', verify_expires = '' WHERE id = ?", user.id);
    return { ok: false, email: target };
  }
  run("UPDATE users SET email = ?, email_verified = 1, pending_email = '', verify_token_hash = '', verify_expires = '' WHERE id = ?", target, user.id);
  const fresh = byId(user.id);
  claimOrdersByEmail(fresh);
  return { ok: true, email: target, changed: target !== user.email, user: fresh };
}
const cancelPendingEmail = (user) => run("UPDATE users SET pending_email = '', verify_token_hash = '', verify_expires = '' WHERE id = ? AND pending_email != ''", user.id);

// ---- two-factor sign-in (TOTP) ---------------------------------------------------------------
const totpUri = (user, brand) => `otpauth://totp/${encodeURIComponent(brand)}:${encodeURIComponent(user.email)}?secret=${user.totp_secret}&issuer=${encodeURIComponent(brand)}&algorithm=SHA1&digits=6&period=30`;
const startTotp = (user) => run('UPDATE users SET totp_secret = ?, totp_enabled = 0, totp_last_step = 0 WHERE id = ?', util.newTotpSecret(), user.id);
const cancelTotp = (user) => run("UPDATE users SET totp_secret = '' WHERE id = ? AND totp_enabled = 0", user.id);
const disableTotp = (user) => run("UPDATE users SET totp_enabled = 0, totp_secret = '', totp_last_step = 0, recovery_codes = '[]' WHERE id = ?", user.id);
// Accepts the current 30-second step and its neighbours; a step that was used once is not accepted again.
function checkTotp(user, code) {
  const c = String(code || '').replace(/\D/g, '');
  if (c.length !== 6 || !user.totp_secret) return false;
  const step = Math.floor(Date.now() / 30000);
  let hit = 0;
  for (const s of [step - 1, step, step + 1]) {
    if (safeEqual(util.totpCode(user.totp_secret, s), c) && s > user.totp_last_step && !hit) hit = s;
  }
  if (!hit) return false;
  run('UPDATE users SET totp_last_step = ? WHERE id = ?', hit, user.id);
  return true;
}
const normRecovery = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// Turns two-factor sign-in on and returns the recovery codes. They are shown once; only hashes are kept.
function enableTotp(user) {
  const codes = Array.from({ length: 8 }, () => `${util.randomChars(5)}-${util.randomChars(5)}`);
  run('UPDATE users SET totp_enabled = 1, recovery_codes = ? WHERE id = ?', JSON.stringify(codes.map((c) => util.sha256(normRecovery(c)))), user.id);
  return codes;
}
function recoveryHashes(user) {
  try { const a = JSON.parse(user.recovery_codes); return Array.isArray(a) ? a.map(String) : []; } catch { return []; }
}
function useRecoveryCode(user, input) {
  const c = normRecovery(input);
  if (c.length !== 10) return false;
  const hash = util.sha256(c);
  const list = recoveryHashes(user);
  let at = -1;
  list.forEach((h, i) => { if (safeEqual(h, hash)) at = i; });
  if (at < 0) return false;
  list.splice(at, 1);
  run('UPDATE users SET recovery_codes = ? WHERE id = ?', JSON.stringify(list), user.id);
  return true;
}
// Second step of a sign-in: a six-digit code from the app, or one of the recovery codes.
const secondFactorOk = (user, input) => (normRecovery(input).length === 10 ? useRecoveryCode(user, input) : checkTotp(user, input));

// ---- orders of an account --------------------------------------------------------------------
// Orders placed as a guest with the same address join the account, but only once the address is confirmed:
// otherwise anyone could collect a stranger's orders by registering their address.
function claimOrdersByEmail(user) {
  if (!user || !user.email_verified) return 0;
  return Number(run("UPDATE orders SET user_id = ? WHERE user_id IS NULL AND is_demo = 0 AND email != '' AND lower(email) = ?", user.id, user.email).changes);
}
// The order ID alone is not proof enough: it travels in shared tracking links and on reports issued earlier.
// An order placed with an email address joins only the account whose confirmed address is the same one.
// An order without an address joins by its ID only while none of its reports has been published.
// The example order belongs to nobody.
const hasPublishedReport = (orderId) => !!get('SELECT 1 AS x FROM certificates c JOIN order_samples s ON s.id = c.sample_id WHERE s.order_id = ? LIMIT 1', orderId);
function attachOrder(user, rawNo) {
  const no = orders.normalizeOrderNo(rawNo);
  if (!no) return { ok: false, code: 'invalid' };
  const order = get('SELECT id, order_no, user_id, email, is_demo FROM orders WHERE order_no = ?', no);
  if (!order) return { ok: false, code: 'notfound', orderNo: no };
  if (order.is_demo) return { ok: false, code: 'example', orderNo: no };
  if (order.user_id === user.id) return { ok: true, code: 'already', orderNo: no };
  if (order.user_id) return { ok: false, code: 'taken', orderNo: no };
  if (order.email) {
    if (!user.email_verified || order.email.toLowerCase() !== user.email) return { ok: false, code: 'email', orderNo: no };
  } else if (hasPublishedReport(order.id)) return { ok: false, code: 'published', orderNo: no };
  run('UPDATE orders SET user_id = ? WHERE id = ? AND user_id IS NULL', user.id, order.id);
  return { ok: true, code: 'attached', orderNo: no };
}
// What the sign-in and sign-up pages can say about an order that travels with them (?order=), before anyone is
// signed in: the rules of attachOrder, so the page promises only what will happen.
function attachOutlook(rawNo) {
  const no = orders.normalizeOrderNo(rawNo);
  if (!no) return { code: 'invalid' };
  const order = get('SELECT id, user_id, email, is_demo FROM orders WHERE order_no = ?', no);
  if (!order) return { code: 'notfound', orderNo: no };
  if (order.is_demo) return { code: 'example', orderNo: no };
  if (order.user_id) return { code: 'linked', orderNo: no };
  if (order.email) return { code: 'email', orderNo: no };
  return { code: hasPublishedReport(order.id) ? 'published' : 'open', orderNo: no };
}
function outlookMessage(r, mode) {
  const no = r.orderNo;
  switch (r.code) {
    case 'open': return { ok: true, text: `Order ${no} joins your account when you ${mode === 'signup' ? 'create it' : 'sign in'}.` };
    case 'email': return { ok: true, text: `Order ${no} joins your account once the email address it was placed with is confirmed for this account.` };
    case 'linked': return { ok: false, text: `Order ${no} is already saved in an account. If it is yours, sign in to that account. You can still follow it with its order ID.` };
    case 'example': return { ok: false, text: `The example order ${no} cannot be added to an account. It stays open to anyone with its order ID.` };
    case 'published': case 'notfound': return { ok: false, text: attachMessage({ ...r, orderNo: no }) };
    default: return { ok: false, text: `Whether order ${no} can be added is checked when you ${mode === 'signup' ? 'create the account' : 'sign in'}. Either way you can follow it with its order ID.` };
  }
}
// What the customer is told about an order that was not added. The same words on the orders page and after sign-in.
function attachMessage(r) {
  switch (r.code) {
    case 'example': return 'The example order cannot be added to an account.';
    case 'taken': return `Order ${r.orderNo} is already linked to another account. You can still follow it with its ID.`;
    case 'email': return `Order ${r.orderNo} joins only the account that uses the email address it was placed with, once that address is confirmed. You can still follow it with its order ID.`;
    case 'published': return `Order ${r.orderNo} already has a published report, so it can no longer be added to an account. You can still follow it with its order ID.`;
    case 'notfound': return `No order matches ${r.orderNo}. Check the ID in your confirmation.`;
    default: return 'Order IDs have the form ORD-XXXXX.';
  }
}

const STEP_LABELS = { ...orders.LABELS, certificate_issued: 'Report ready' };
const STATUS_CLASS = { awaiting_payment: 'pay', paid: 'wait', in_transit: 'wait', received: 'run', in_analysis: 'run', analysis_complete: 'run', certificate_issued: 'done' };
const CLOSED = ['certificate_issued', 'cancelled', 'refunded'];

const shortDate = (iso) => {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const opts = { day: 'numeric', month: 'short', timeZone: 'UTC' };
  if (d.getUTCFullYear() !== new Date().getUTCFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('en-GB', opts);
};
// A neutral product photo that fits what was sent in (the same choice the catalog makes).
function thumbFor(samples) {
  if (samples.length > 1) return '/static/img/site/n-vials.jpg';
  const s = samples[0] || {};
  return typeof store.thumbOf === 'function' ? store.thumbOf({ id: s.test_id, slug: s.test_slug, name: s.test_name }) : '/static/img/site/n-vial.jpg';
}
function ordersOf(userId) {
  return all('SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC', userId).map((o) => {
    const samples = orders.samplesOf(o.id);
    const first = samples[0];
    const step = orders.FLOW.indexOf(o.status) + 1;                      // 0 for cancelled and refunded orders
    const title = first ? `${first.test_name}${first.declared_amount ? ` ${first.declared_amount}` : ''}` : o.order_no;
    // A revoked report is not a ready one: the order says so instead of "Report ready".
    const revoked = o.status === 'certificate_issued' && samples.some((s) => s.cert && s.cert.status !== 'active');
    return {
      order_no: o.order_no, status: o.status, label: revoked ? 'Report revoked' : (STEP_LABELS[o.status] || o.status), cls: revoked ? 'fail' : (STATUS_CLASS[o.status] || 'run'), example: !!o.is_demo,
      active: !CLOSED.includes(o.status), step, steps: orders.FLOW.length, pct: step ? Math.round((step / orders.FLOW.length) * 100) : 0,
      title, more: Math.max(0, samples.length - 1), samples: samples.length, thumb: thumbFor(samples),
      created_at: o.created_at, day: shortDate(o.created_at), total_cents: o.total_cents,
      pay_method: o.pay_method, pay_asset: o.pay_asset, pay_amount: o.pay_amount,
      reports: samples.filter((s) => s.cert && s.cert.status === 'active').length,
    };
  });
}

const numOrNull = (n) => (n === null || n === undefined || n === '' || isNaN(Number(n)) ? null : Number(n));
// PASS or FAIL exactly as the report itself states it (the sheet model is what the report page and the PDF print).
function overallOf(d) {
  if (!d) return '';
  try { const o = certs.sheetModel(d).overall; if (o) return o; } catch { /* fall back to the stored verdict */ }
  if (d.summary && d.summary.overall) return d.summary.overall;
  return d.verdict === 'CONFIRMED' ? 'PASS' : d.verdict ? 'FAIL' : '';
}
// Reports (signed certificates) that belong to the samples of this account's orders, newest first.
function reportsOf(userId) {
  return all(`SELECT c.public_id, c.status, c.is_demo, c.created_at, c.revoke_reason, o.order_no, s.sample_code, s.test_name, s.declared_amount,
      (SELECT payload FROM cert_revisions WHERE certificate_id = c.id ORDER BY rev DESC LIMIT 1) AS payload
    FROM certificates c JOIN order_samples s ON s.id = c.sample_id JOIN orders o ON o.id = s.order_id
    WHERE o.user_id = ? ORDER BY c.created_at DESC, c.id DESC`, userId).map((r) => {
    let d = null; try { d = JSON.parse(r.payload); } catch { /* listed without values */ }
    const sample = (d && d.sample) || {}, results = (d && d.results) || {};
    const substance = sample.substance || r.test_name;
    const declared = sample.declared_amount !== undefined ? sample.declared_amount : r.declared_amount;
    const purity = numOrNull(results.hplc_purity_pct);
    const content = numOrNull(results.content_mg);
    const labelMg = numOrNull(results.label_mg) || (/^\s*([\d.]+)\s*mg\b/i.exec(String(declared || '')) || [])[1];      // "10 mg" on the label
    const pctLabel = content !== null && Number(labelMg) > 0 ? Math.round((content / Number(labelMg)) * 1000) / 10 : null;
    // Headline value: purity where it was measured, else the amount found.
    const headline = purity !== null ? { value: purity.toFixed(2), unit: '% purity' } : content !== null ? { value: content.toFixed(2), unit: 'mg found' } : null;
    const detail = [purity !== null && content !== null ? `${content.toFixed(2)} mg found` : '', pctLabel !== null ? `${pctLabel.toFixed(1)} % of label` : ''].filter(Boolean).join(' · ');
    const revoked = r.status !== 'active';
    const overall = overallOf(d);
    // A revoked report shows no result as its headline, and says why it was revoked.
    return {
      public_id: r.public_id, order_no: r.order_no, sample_code: r.sample_code, revoked, sample: !!r.is_demo,
      title: `${substance}${declared ? ` ${declared}` : ''}`, day: shortDate(d && d.issued_at ? d.issued_at : r.created_at),
      headline: revoked ? null : headline, detail: revoked ? `Revoked: ${String(r.revoke_reason || '').trim().replace(/\.+$/, '') || 'no longer valid'}.` : detail || `Sample ${r.sample_code}`,
      outcome: revoked ? { label: 'Revoked', cls: 'fail' } : overall === 'PASS' ? { label: 'Pass', cls: 'done' } : overall === 'FAIL' ? { label: 'Fail', cls: 'pay' } : { label: 'Report', cls: 'run' },
    };
  });
}

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const word = (n) => WORDS[n] || String(n);
function summaryLine(list) {
  const active = list.filter((o) => o.active);
  const pay = active.filter((o) => o.status === 'awaiting_payment').length;
  const rest = active.length - pay;
  const parts = [];
  if (pay) parts.push(`${word(pay)} order${pay === 1 ? ' is' : 's are'} waiting for payment.`);
  if (rest) parts.push(pay ? `${word(rest)} more ${rest === 1 ? 'is' : 'are'} in progress.` : `${word(rest)} order${rest === 1 ? ' is' : 's are'} in progress.`);
  if (!parts.length) parts.push(list.length ? 'No open orders at the moment.' : 'No orders yet. Orders you place while signed in appear here.');
  return parts.join(' ');
}
function noticesFor(list) {
  const out = [];
  for (const o of list) {
    if (o.status === 'awaiting_payment') {
      const how = o.pay_method === 'crypto' && o.pay_amount ? `Send ${o.pay_amount} ${o.pay_asset} to start the analysis.` : `Pay ${util.money(o.total_cents)} to start the analysis.`;
      out.push({ icon: 'wallet', order_no: o.order_no, lead: `${o.order_no} is waiting for payment.`, text: how, link: 'Open payment' });
    } else if (o.status === 'paid') {
      out.push({ icon: 'package', order_no: o.order_no, lead: `${o.order_no} is waiting for your sample.`, text: 'Payment is confirmed. Send the sample so the analysis can start.', link: 'Shipping instructions' });
    }
  }
  return out.slice(0, 3);
}
// Everything the overview shows. Every figure is computed from the customer's own records.
function overview(userId) {
  const list = ordersOf(userId);
  const reports = reportsOf(userId);
  const turn = get(`SELECT AVG(julianday(i.at) - julianday(r.at)) AS d FROM orders o
    JOIN order_events r ON r.order_id = o.id AND r.status = 'received'
    JOIN order_events i ON i.order_id = o.id AND i.status = 'certificate_issued' WHERE o.user_id = ? AND o.is_demo = 0`, userId).d;
  const active = list.filter((o) => o.active);
  // Example orders and sample reports never count in the figures.
  return {
    orders: list, active, reports, latest: reports.slice(0, 3), notices: noticesFor(list), summary: summaryLine(list),
    stats: {
      active: active.filter((o) => !o.example).length, reports: reports.filter((r) => !r.revoked && !r.sample).length,
      turnaround: turn === null || turn === undefined ? null : (Math.round(turn * 10) / 10).toFixed(1), underADay: turn !== null && turn !== undefined && turn < 1,
    },
  };
}
const counts = (userId) => ({
  orders: get('SELECT COUNT(*) AS n FROM orders WHERE user_id = ?', userId).n,
  reports: get('SELECT COUNT(*) AS n FROM certificates c JOIN order_samples s ON s.id = c.sample_id JOIN orders o ON o.id = s.order_id WHERE o.user_id = ?', userId).n,
});
function profile(user) {
  const name = user.name || '';
  const parts = name.split(' ').filter(Boolean);
  const initials = (parts.length ? parts.slice(0, 2).map((p) => p[0]).join('') : user.email.slice(0, 2)).toUpperCase();
  return { name, first: parts[0] || '', initials, email: user.email, verified: !!user.email_verified, pending_email: user.pending_email, totp: !!user.totp_enabled };
}

// ---- emails: short, plain, HTML and text, no tracking ----------------------------------------
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// The layout and the button of the order emails (src/mail.js), so every message looks the same.
function emailHtml(S, heading, paragraphs, action) {
  const body = paragraphs.map((t) => `<p style="margin:0 0 16px">${esc(t)}</p>`).join('');
  const button = action ? `${mail.button(action.url, action.label)}
<p style="margin:0 0 16px;color:${mail.MUTED};font-size:13px;word-break:break-all">If the button does not work, copy this address into your browser:<br>${esc(action.url)}</p>` : '';
  return mail.layout(S, heading, body + button, heading);
}
function send(to, kind, subject, heading, paragraphs, action, userId = null) {
  const S = settings();
  const text = `${heading}\n\n${paragraphs.join('\n\n')}${action ? `\n\n${action.label}:\n${action.url}` : ''}\n\n--\n${S.brand_name} · ${certs.companyLine(S)}\n`;
  // Not awaited by the caller on purpose: how long the mail server takes must not show in the response time.
  // The outbox row is tied to the account, so deleting the account removes it even after a change of address.
  return mail.deliver({ to, subject: `${S.brand_name}: ${subject}`, html: emailHtml(S, heading, paragraphs, action), text, kind })
    .then((r) => { if (r && r.id && userId) run('UPDATE emails SET user_id = ? WHERE id = ?', userId, r.id); return r; })
    .catch((e) => { console.error('[accounts] mail failed:', e.message); return null; });
}
function sendVerification(user) {
  // A new address that already belongs to another account gets no link; the page answers the same either way.
  if (user.pending_email && byEmail(user.pending_email)) return Promise.resolve(null);
  const token = issueVerify(user);
  const url = `${config.BASE_URL}/account/confirm/${token}`;
  if (user.pending_email) {
    return send(user.pending_email, 'account_verify', 'confirm your new email address', 'Confirm your new email address',
      ['You asked to use this address for your account. Confirm it and it replaces the current one.', 'The link works for 24 hours. If you did not ask for this, ignore this message and nothing changes.'], { url, label: 'Confirm email address' }, user.id);
  }
  return send(user.email, 'account_verify', 'confirm your email address', 'Confirm your email address',
    ['Thank you for creating an account. Confirm this address so that orders placed with it are added to your account automatically.', 'The link works for 24 hours. If you did not create an account, ignore this message.'], { url, label: 'Confirm email address' }, user.id);
}
function sendReset(user) {
  const url = `${config.BASE_URL}/reset/${issueReset(user)}`;
  return send(user.email, 'account_reset', 'reset your password', 'Reset your password',
    ['Use the link below to choose a new password. It works once and for one hour.', 'If you did not ask for this, ignore this message. Your password stays as it is.'], { url, label: 'Choose a new password' }, user.id);
}
const sendPasswordChanged = (user) => send(user.email, 'account_password_changed', 'your password was changed', 'Your password was changed',
  ['The password of your account was changed just now. Sessions on other devices have been signed out.', 'If this was not you, reset your password right away.'], { url: `${config.BASE_URL}/forgot`, label: 'Reset password' }, user.id);
const sendEmailChangeNotice = (user) => send(user.email, 'account_email_change', 'email address change requested', 'A change of email address was requested',
  ['Someone signed in to your account asked to move it to a different email address. The change takes effect only after the new address is confirmed.', 'If this was not you, reset your password right away.'], { url: `${config.BASE_URL}/forgot`, label: 'Reset password' }, user.id);

// Starts a change of address. The account keeps its current address until the new one is confirmed.
function requestEmailChange(user, email) {
  run("UPDATE users SET pending_email = ?, verify_token_hash = '', verify_expires = '' WHERE id = ?", email, user.id);
  sendVerification(byId(user.id));
  sendEmailChangeNotice(user);
}

module.exports = {
  PASSWORD_MIN, normEmail, validEmail, cleanName, passwordProblem, localPath, limiter,
  byId, byEmail, stamp, createUser, authenticate, passwordOk, touchLogin, setPassword, setName, deleteUser,
  byResetToken, resetPassword, byVerifyToken, confirmEmail, cancelPendingEmail, requestEmailChange,
  totpUri, startTotp, cancelTotp, disableTotp, checkTotp, enableTotp, recoveryHashes, secondFactorOk,
  claimOrdersByEmail, attachOrder, attachMessage, attachOutlook, outlookMessage, ordersOf, reportsOf, overview, counts, profile,
  sendVerification, sendReset, sendPasswordChanged,
};
