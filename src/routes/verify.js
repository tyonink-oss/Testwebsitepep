'use strict';
const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { get, all, run, now, setting } = require('../db');
const certs = require('../certs');
const qr = require('../qr');
const { buildTrace, layout, svgPath } = require('../chromatogram');
const { certificatePdf } = require('../pdf');
const { normalizeCertId, rateLimiter } = require('../util');

const lookupLimit = rateLimiter(40, 10 * 60 * 1000);
const prefix = () => setting('cert_prefix') || config.CERT_PREFIX;

function recentCertificates(limit) {
  return all(`SELECT c.public_id, c.status, c.is_demo, c.created_at, b.batch_no, b.tested_on, p.name AS product_name, p.slug AS product_slug
    FROM certificates c JOIN batches b ON b.id = c.batch_id JOIN products p ON p.id = b.product_id ORDER BY c.created_at DESC LIMIT ?`, limit);
}

// Lookup form. Accepts a certificate ID or a batch number.
router.get('/verify', (req, res) => {
  const raw = String(req.query.id || '').trim().slice(0, 40);
  if (!raw) return res.render('verify', { title: 'Verify a certificate', prefix: prefix(), recent: recentCertificates(5) });
  if (!lookupLimit(req.ip)) return res.status(429).render('verify', { title: 'Verify a certificate', prefix: prefix(), recent: [], query: raw, error: 'Too many lookups from this connection. Wait a few minutes and try again.' });
  const id = normalizeCertId(raw, prefix());
  let found = id ? get('SELECT public_id FROM certificates WHERE public_id = ?', id) : null;
  if (!found) {
    const b = get(`SELECT c.public_id FROM batches b JOIN certificates c ON c.batch_id = b.id WHERE b.batch_no = ? COLLATE NOCASE ORDER BY c.id DESC LIMIT 1`, raw);
    if (b) found = b;
  }
  run('INSERT INTO verify_log (at, public_id, found) VALUES (?,?,?)', now(), (id || raw).slice(0, 40), found ? 1 : 0);
  if (found) return res.redirect(`/verify/${found.public_id}`);
  res.status(404).render('verify', { title: 'Verify a certificate', prefix: prefix(), recent: recentCertificates(5), query: raw, notFound: true });
});

// Fractions (0..1) for the three gauge rings.
function gaugeValues(data) {
  const R = data.results, spec = data.specification;
  const clamp = (v) => Math.max(0, Math.min(1, v));
  return {
    purity: clamp(((R.hplc_purity_pct || 0) - 95) / 5).toFixed(4),
    content: R.content_mg !== null && R.label_mg ? clamp(R.content_mg / R.label_mg / 1.2).toFixed(4) : '0',
    endotoxin: R.endotoxin.value_eu_mg !== null ? clamp(1 - R.endotoxin.value_eu_mg / spec.endotoxin_max_eu_mg).toFixed(4) : '0',
  };
}
// 16 x 16 cells from the 256 bits of the record hash; cells in the first two rows carry the accent.
function fingerprint(hashHex) {
  const cells = [];
  const bytes = Buffer.from(hashHex, 'hex');
  for (let i = 0; i < 256; i++) {
    if ((bytes[i >> 3] >> (7 - (i & 7))) & 1) cells.push({ x: (i % 16) + 0.09, y: Math.floor(i / 16) + 0.09, o: bytes[i >> 3] % 7 === 0, d: Math.round((i % 16) * 22 + Math.floor(i / 16) * 34) });
  }
  return cells;
}
// Positions of the observed ions on an m/z axis.
function msAxis(ions) {
  if (!ions.length) return { ions: [], ticks: [] };
  const mzs = ions.map((i) => i.mz);
  const lo = Math.floor((Math.min(...mzs) - 120) / 100) * 100, hi = Math.ceil((Math.max(...mzs) + 120) / 100) * 100;
  const x = (v) => Math.round((30 + (v - Math.max(0, lo)) / (hi - Math.max(0, lo)) * 750) * 10) / 10;
  const step = (hi - lo) > 1600 ? 400 : (hi - lo) > 800 ? 200 : 100;
  const ticks = [];
  for (let v = Math.max(0, lo); v <= hi; v += step) ticks.push({ v, x: x(v) });
  return { ions: ions.map((i) => ({ ...i, x: x(i.mz) })), ticks };
}

function pickRevision(c, revParam) {
  const n = parseInt(revParam, 10);
  return (n && c.revisions.find((r) => r.rev === n)) || c.current;
}

router.get('/verify/public-key.pem', (req, res) => res.type('application/x-pem-file').send(certs.publicKeyPem));

// Machine-readable record: the exact signed bytes, the signature and the public key.
router.get('/verify/:id.json', (req, res) => {
  const c = certs.loadCertificate(req.params.id.toUpperCase());
  if (!c) return res.status(404).json({ error: 'not_found' });
  const rev = pickRevision(c, req.query.rev);
  res.json({
    id: c.cert.public_id, status: c.cert.status, revoked_at: c.cert.revoked_at || null, revoke_reason: c.cert.revoke_reason || null,
    revision: rev.rev, latest_revision: c.current.rev, signature_valid: rev.valid,
    algorithm: 'Ed25519', key_id: rev.key_id, public_key_pem: certs.publicKeyPem,
    sha256: rev.hash, signature_base64: rev.signature, signed_payload: rev.payload,
  });
});

router.get('/verify/:id/qr.png', async (req, res, next) => {
  try {
    const c = get('SELECT public_id FROM certificates WHERE public_id = ?', req.params.id.toUpperCase());
    if (!c) return res.status(404).end();
    res.type('png').set('Cache-Control', 'public, max-age=3600').send(await qr.png(`${config.BASE_URL}/verify/${c.public_id}`));
  } catch (e) { next(e); }
});

router.get('/verify/:id/certificate.pdf', (req, res) => {
  const c = certs.loadCertificate(req.params.id.toUpperCase());
  if (!c) return res.status(404).render('error', { title: 'Certificate not found', code: 404, message: 'No certificate exists with that ID.' });
  const rev = pickRevision(c, req.query.rev);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${c.cert.public_id}-rev${rev.rev}.pdf"`);
  certificatePdf({ rev, cert: c.cert }).pipe(res);
});

// The original report from the laboratory, when one was uploaded next to the record.
router.get('/verify/:id/lab-report.pdf', (req, res) => {
  const c = get('SELECT * FROM certificates WHERE public_id = ?', req.params.id.toUpperCase());
  const file = c && c.lab_report_file ? path.join(config.DATA_DIR, 'uploads', 'lab-reports', path.basename(c.lab_report_file)) : '';
  if (!file || !fs.existsSync(file)) return res.status(404).render('error', { title: 'Report not found', code: 404, message: 'No laboratory report is attached to this certificate.' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${c.public_id}-lab-report.pdf"`);
  fs.createReadStream(file).pipe(res);
});

router.get('/verify/:id', (req, res) => {
  const id = normalizeCertId(req.params.id, prefix()) || req.params.id.toUpperCase();
  if (id !== req.params.id) return res.redirect(301, `/verify/${id}${req.query.rev ? '?rev=' + encodeURIComponent(req.query.rev) : ''}`);
  const c = certs.loadCertificate(id);
  if (!c) {
    run('INSERT INTO verify_log (at, public_id, found) VALUES (?,?,0)', now(), id.slice(0, 40));
    return res.status(404).render('verify', { title: 'Verify a certificate', prefix: prefix(), recent: recentCertificates(5), query: id, notFound: true });
  }
  run('INSERT INTO verify_log (at, public_id, found) VALUES (?,?,1)', now(), id);
  const rev = pickRevision(c, req.query.rev);
  const data = rev.data;
  const trace = buildTrace(data.hplc);
  const W = 960, H = 380;
  const L = layout(trace, W, H, { l: 54, r: 18, t: 22, b: 40 });
  const verifyUrl = `${config.BASE_URL}/verify/${id}`;
  res.render('certificate', {
    title: `${data.product.name} · ${id}`,
    c, rev, data, R: data.results, verifyUrl,
    isLatest: rev.rev === c.current.rev,
    dots: ' . '.repeat(60),
    gauge: gaugeValues(data),
    finger: fingerprint(rev.hash),
    ms: msAxis(data.results.ms.ions || []),
    mainRt: (trace.peaks.find((p) => p.is_main) || { rt: 0 }).rt,
    qrSvg: qr.svg(verifyUrl),
    chart: {
      w: W, h: H, path: svgPath(trace, L), xTicks: L.xTicks.map((t) => ({ t, x: L.x(t) })), yTicks: L.yTicks.map((v) => ({ v, y: L.y(v) })),
      pad: L.pad, peaks: trace.peaks.map((p) => ({ ...p, x: L.x(p.rt), y: L.y(p.height) })),
      json: JSON.stringify({ run: trace.run, top: L.top, pad: L.pad, w: W, h: H, points: trace.points, peaks: trace.peaks }),
    },
    lookups: get('SELECT COUNT(*) AS n FROM verify_log WHERE public_id = ? AND found = 1', id).n,
    product: c.product,
    noindex: !!c.cert.is_demo,
  });
});

// Public ledger of every certificate ever issued, including revoked ones.
router.get('/certificates', (req, res) => {
  const rows = all(`SELECT c.public_id, c.status, c.is_demo, c.created_at, b.batch_no, b.tested_on, p.name AS product_name, p.slug AS product_slug,
      (SELECT MAX(rev) FROM cert_revisions WHERE certificate_id = c.id) AS revs,
      (SELECT payload FROM cert_revisions WHERE certificate_id = c.id ORDER BY rev DESC LIMIT 1) AS payload
    FROM certificates c JOIN batches b ON b.id = c.batch_id JOIN products p ON p.id = b.product_id ORDER BY b.tested_on DESC, c.id DESC`)
    .map((r) => { let d = {}; try { d = JSON.parse(r.payload); } catch { /* shown without values */ } return { ...r, purity: d.results ? d.results.hplc_purity_pct : null, verdict: d.verdict, payload: undefined }; });
  res.render('certificates', { title: 'Certificate ledger', rows });
});

module.exports = router;
