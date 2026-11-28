'use strict';
const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { get, run, now, setting } = require('../db');
const certs = require('../certs');
const store = require('../store');
const qr = require('../qr');
const { certificatePdf } = require('../pdf');
const { normalizeCertId, rateLimiter } = require('../util');
const { limiter } = require('../accounts');

const lookupLimit = rateLimiter(40, 10 * 60 * 1000);
// Every route that takes a report ID (the page, its JSON, PDF, QR image and attachment) is limited per connection:
// strictly for IDs that match no report (40 per 10 minutes, counted together with the form above), generously for
// real reports. Only a miss under the limit is logged. The QR images have a budget of their own: an order page
// shows one per report, so loading them never uses up the look-ups that open the reports themselves.
const verifyMisses = limiter(40, 10 * 60 * 1000);
const verifyLookups = rateLimiter(300, 10 * 60 * 1000);
const qrLookups = rateLimiter(600, 10 * 60 * 1000);
const TOO_MANY = 'Too many lookups from this connection. Wait a few minutes and try again.';
const gate = (lookups) => (req, res, next) => {
  if (!verifyMisses.blocked(req.ip) && lookups(req.ip)) return next();
  res.set('Retry-After', '600');
  if (req.path.endsWith('.json')) return res.status(429).json({ error: 'rate_limited' });
  if (req.path.endsWith('.png')) return res.status(429).end();
  res.status(429).render('verify', { title: 'Verify a report', prefix: prefix(), recent: [], query: String(req.params.id || '').slice(0, 40), error: TOO_MANY });
};
const verifyGate = gate(verifyLookups);
const qrGate = gate(qrLookups);
// A look-up is counted at most once per connection, report and day, so reloading the page does not raise its
// "Looked up N times". Kept in memory only: after a restart one more reload can count.
const counted = new Set();
let countedDay = '';
function recordLookup(req, id) {
  const day = now().slice(0, 10);
  if (day !== countedDay || counted.size > 100000) { counted.clear(); countedDay = day; }
  const key = `${req.ip}|${id}`;
  if (counted.has(key)) return;
  counted.add(key);
  run('INSERT INTO verify_log (at, public_id, found) VALUES (?,?,1)', now(), id);
}
// The JSON, the QR image and the attachment are never search results; the PDF only where the page is indexable.
const noindex = (res) => res.set('X-Robots-Tag', 'noindex, nofollow');
const prefix = () => setting('cert_prefix') || config.CERT_PREFIX;
const recent = () => store.certificateRows({ publicOnly: true, limit: 5 });

// Finds a certificate from whatever the visitor typed: the standard form or a literal ID.
function resolveId(raw) {
  const literal = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
  for (const id of [normalizeCertId(raw, prefix()), literal, literal.startsWith(prefix() + '-') ? '' : `${prefix()}-${literal}`]) {
    if (id && get('SELECT 1 AS x FROM certificates WHERE public_id = ?', id)) return id;
  }
  return '';
}

router.get('/verify', (req, res) => {
  const raw = String(req.query.id || '').trim().slice(0, 40);
  if (!raw) return res.render('verify', { title: 'Verify a report', prefix: prefix(), recent: recent() });
  if (!lookupLimit(req.ip) || verifyMisses.blocked(req.ip)) return res.status(429).render('verify', { title: 'Verify a report', prefix: prefix(), recent: [], query: raw, error: TOO_MANY });
  const id = resolveId(raw);
  if (id) return res.redirect(`/verify/${id}`);
  verifyMisses.hit(req.ip);
  run('INSERT INTO verify_log (at, public_id, found) VALUES (?,?,0)', now(), raw.toUpperCase().slice(0, 40));
  res.status(404).render('verify', { title: 'Verify a report', prefix: prefix(), recent: recent(), query: raw, notFound: true });
});

const pickRevision = (c, revParam) => { const n = parseInt(revParam, 10); return (n && c.revisions.find((r) => r.rev === n)) || c.current; };

router.get('/verify/public-key.pem', (req, res) => res.type('application/x-pem-file').send(certs.publicKeyPem));

// Machine-readable record: the exact signed bytes, the signature and the public key.
router.get('/verify/:id.json', verifyGate, (req, res) => {
  noindex(res);
  const c = certs.loadCertificate(req.params.id.toUpperCase());
  if (!c) { verifyMisses.hit(req.ip); return res.status(404).json({ error: 'not_found' }); }
  const rev = pickRevision(c, req.query.rev);
  res.json({
    id: c.cert.public_id, status: c.cert.status, revoked_at: c.cert.revoked_at || null, revoke_reason: c.cert.revoke_reason || null,
    revision: rev.rev, latest_revision: c.current.rev, signature_valid: rev.valid,
    algorithm: 'Ed25519', key_id: rev.key_id, public_key_pem: certs.publicKeyPem,
    sha256: rev.hash, signature_base64: rev.signature, signed_payload: rev.payload,
  });
});

router.get('/verify/:id/qr.png', qrGate, async (req, res, next) => {
  try {
    const c = get('SELECT public_id FROM certificates WHERE public_id = ?', req.params.id.toUpperCase());
    noindex(res);
    if (!c) { verifyMisses.hit(req.ip); return res.status(404).end(); }
    res.type('png').set('Cache-Control', 'public, max-age=3600').send(await qr.png(`${config.BASE_URL}/verify/${c.public_id}`));
  } catch (e) { next(e); }
});

// The name a saved PDF gets: "<Brand>-report-<ID>.pdf", and "-rev<N>" for a later revision. The brand is the
// one in the settings (BRAND_NAME until it is changed there), reduced to letters, digits and dashes.
function pdfFileName(publicId, rev) {
  const brand = String(setting('brand_name') || config.BRAND_NAME).normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'Lab';
  return `${brand}-report-${publicId}${rev > 1 ? `-rev${rev}` : ''}.pdf`;
}

// ?download=1 asks the browser to save the file instead of showing it. The PDF is made in memory first, so the
// response carries a Content-Length and a HEAD request answers with the same headers and no body.
router.get('/verify/:id/certificate.pdf', verifyGate, (req, res, next) => {
  const c = certs.loadCertificate(req.params.id.toUpperCase());
  if (!c) { verifyMisses.hit(req.ip); return res.status(404).render('error', { title: 'Report not found', code: 404, message: 'No report exists with that ID.' }); }
  const rev = pickRevision(c, req.query.rev);
  if (!c.cert.is_public || c.cert.is_demo || c.cert.status !== 'active' || !rev.valid || rev.rev !== c.current.rev) noindex(res);
  if (!rev.data) return res.status(409).render('error', { title: 'Report not available', code: 409, message: 'The stored data of this report cannot be read, so no PDF can be made from it.' });
  const doc = certificatePdf({ rev, cert: c.cert, latest: c.current.rev });
  const chunks = [];
  doc.on('data', (b) => chunks.push(b));
  doc.on('error', next);
  doc.on('end', () => {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${pdfFileName(c.cert.public_id, rev.rev)}"`);
    res.setHeader('Cache-Control', 'no-cache');
    res.send(Buffer.concat(chunks));
  });
});

// A file attached to the record by the laboratory (instrument report or raw data).
// Any 404 here counts as a miss: an unknown ID and a report without a file get the same answer.
router.get('/verify/:id/attachment', verifyGate, (req, res) => {
  const c = get('SELECT * FROM certificates WHERE public_id = ?', req.params.id.toUpperCase());
  const file = c && c.lab_report_file ? path.join(config.DATA_DIR, 'uploads', 'lab-reports', path.basename(c.lab_report_file)) : '';
  noindex(res);
  if (!file || !fs.existsSync(file)) { verifyMisses.hit(req.ip); return res.status(404).render('error', { title: 'Attachment not found', code: 404, message: 'No file is attached to this report.' }); }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${c.public_id}-instrument-report.pdf"`);
  fs.createReadStream(file).pipe(res);
});

router.get('/verify/:id', verifyGate, (req, res) => {
  const id = resolveId(req.params.id);
  if (!id) {
    verifyMisses.hit(req.ip);
    run('INSERT INTO verify_log (at, public_id, found) VALUES (?,?,0)', now(), req.params.id.toUpperCase().slice(0, 40));
    return res.status(404).render('verify', { title: 'Verify a report', prefix: prefix(), recent: recent(), query: req.params.id, notFound: true });
  }
  if (id !== req.params.id) return res.redirect(301, `/verify/${id}${req.query.rev ? '?rev=' + encodeURIComponent(req.query.rev) : ''}`);
  const c = certs.loadCertificate(id);
  recordLookup(req, id);
  const rev = pickRevision(c, req.query.rev);
  // A payload that no longer parses is shown as an unverified shell, never as an error page.
  const data = rev.data || { id, revision: rev.rev, issued_at: rev.issued_at, sample: {}, results: {} };
  const report = certs.sheetView(data, { cert: c.cert, rev, latest: c.current.rev });
  // ...and without a verdict: nothing that cannot be read is shown as a pass.
  if (!rev.data) Object.assign(report, { title: 'Report data unreadable', verdict_title: '—', verdict_text: 'The stored data of this report cannot be read, so no result is shown.', t_purity: '', t_content: '', t_identity: '', show_identity: false, t_methods: '' });
  const replacement = c.cert.status === 'revoked' && c.cert.sample_id
    ? get("SELECT public_id FROM certificates WHERE sample_id = ? AND status = 'active' AND id != ? ORDER BY id DESC LIMIT 1", c.cert.sample_id, c.cert.id) : null;
  res.render('certificate', {
    title: `${report.title} · ${id}`, c, rev, report, replacement,
    isLatest: rev.rev === c.current.rev,
    checkedAt: now(),
    traceJson: report.trace ? JSON.stringify({ run: report.trace.run, pad: report.trace.pad, w: report.trace.w, h: report.trace.h, base: report.trace.base, points: report.trace.points }).replace(/</g, '\\u003c') : '',
    hasAttachment: !!c.cert.lab_report_file && fs.existsSync(path.join(config.DATA_DIR, 'uploads', 'lab-reports', path.basename(c.cert.lab_report_file))),
    lookups: get('SELECT COUNT(*) AS n FROM verify_log WHERE public_id = ? AND found = 1', id).n,
    noindex: !c.cert.is_public || !!c.cert.is_demo || report.state !== 'valid',
  });
});

router.get('/certificates', (req, res) => res.redirect(301, '/results'));

module.exports = router;
