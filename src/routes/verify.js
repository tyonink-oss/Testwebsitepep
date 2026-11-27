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
const { buildTrace, layout, svgPath } = require('../chromatogram');
const { certificatePdf } = require('../pdf');
const { normalizeCertId, rateLimiter } = require('../util');

const lookupLimit = rateLimiter(40, 10 * 60 * 1000);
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
  if (!raw) return res.render('verify', { title: 'Verify a certificate', prefix: prefix(), recent: recent() });
  if (!lookupLimit(req.ip)) return res.status(429).render('verify', { title: 'Verify a certificate', prefix: prefix(), recent: [], query: raw, error: 'Too many lookups from this connection. Wait a few minutes and try again.' });
  const id = resolveId(raw);
  if (id) return res.redirect(`/verify/${id}`);
  run('INSERT INTO verify_log (at, public_id, found) VALUES (?,?,0)', now(), raw.toUpperCase().slice(0, 40));
  res.status(404).render('verify', { title: 'Verify a certificate', prefix: prefix(), recent: recent(), query: raw, notFound: true });
});

const pickRevision = (c, revParam) => { const n = parseInt(revParam, 10); return (n && c.revisions.find((r) => r.rev === n)) || c.current; };

// Fractions (0..1) for the three gauge rings.
function gaugeValues(data) {
  const R = data.results, spec = data.specification;
  const clamp = (v) => Math.max(0, Math.min(1, v));
  return {
    purity: clamp(((R.hplc_purity_pct || 0) - 90) / 10).toFixed(4),
    content: R.content_mg !== null && R.label_mg ? clamp(R.content_mg / R.label_mg / 1.2).toFixed(4) : '0',
    endotoxin: R.endotoxin.value_eu_mg !== null ? clamp(1 - R.endotoxin.value_eu_mg / spec.endotoxin_max_eu_mg).toFixed(4) : '0',
  };
}
// 16 x 16 cells from the 256 bits of the record hash.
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
  const lo = Math.max(0, Math.floor((Math.min(...mzs) - 120) / 100) * 100), hi = Math.ceil((Math.max(...mzs) + 120) / 100) * 100;
  const x = (v) => Math.round((30 + (v - lo) / (hi - lo) * 750) * 10) / 10;
  const step = (hi - lo) > 1600 ? 400 : (hi - lo) > 800 ? 200 : 100;
  const ticks = [];
  for (let v = lo; v <= hi; v += step) ticks.push({ v, x: x(v) });
  return { ions: ions.map((i) => ({ ...i, x: x(i.mz) })), ticks };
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

// A file attached to the record by the laboratory (instrument report or raw data).
router.get('/verify/:id/attachment', (req, res) => {
  const c = get('SELECT * FROM certificates WHERE public_id = ?', req.params.id.toUpperCase());
  const file = c && c.lab_report_file ? path.join(config.DATA_DIR, 'uploads', 'lab-reports', path.basename(c.lab_report_file)) : '';
  if (!file || !fs.existsSync(file)) return res.status(404).render('error', { title: 'Attachment not found', code: 404, message: 'No file is attached to this certificate.' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${c.public_id}-instrument-report.pdf"`);
  fs.createReadStream(file).pipe(res);
});

router.get('/verify/:id', (req, res) => {
  const id = resolveId(req.params.id);
  if (!id) {
    run('INSERT INTO verify_log (at, public_id, found) VALUES (?,?,0)', now(), req.params.id.toUpperCase().slice(0, 40));
    return res.status(404).render('verify', { title: 'Verify a certificate', prefix: prefix(), recent: recent(), query: req.params.id, notFound: true });
  }
  if (id !== req.params.id) return res.redirect(301, `/verify/${id}${req.query.rev ? '?rev=' + encodeURIComponent(req.query.rev) : ''}`);
  const c = certs.loadCertificate(id);
  run('INSERT INTO verify_log (at, public_id, found) VALUES (?,?,1)', now(), id);
  const rev = pickRevision(c, req.query.rev);
  const data = rev.data;
  const trace = buildTrace(data.hplc);
  const W = 960, H = 380;
  const L = layout(trace, W, H, { l: 54, r: 18, t: 22, b: 40 });
  const verifyUrl = `${config.BASE_URL}/verify/${id}`;
  res.render('certificate', {
    title: `${data.sample.substance} · ${id}`,
    c, rev, data, R: data.results, verifyUrl,
    isLatest: rev.rev === c.current.rev,
    mainRt: (trace.peaks.find((p) => p.is_main) || { rt: 0 }).rt,
    dots: ' . '.repeat(60),
    gauge: gaugeValues(data),
    finger: fingerprint(rev.hash),
    ms: msAxis(data.results.ms.ions || []),
    qrSvg: qr.svg(verifyUrl),
    chart: {
      w: W, h: H, path: svgPath(trace, L), xTicks: L.xTicks.map((t) => ({ t, x: L.x(t) })), yTicks: L.yTicks.map((v) => ({ v, y: L.y(v) })),
      pad: L.pad, peaks: trace.peaks.map((p) => ({ ...p, x: L.x(p.rt), y: L.y(p.height) })),
      json: JSON.stringify({ run: trace.run, top: L.top, pad: L.pad, w: W, h: H, points: trace.points, peaks: trace.peaks }),
    },
    lookups: get('SELECT COUNT(*) AS n FROM verify_log WHERE public_id = ? AND found = 1', id).n,
    noindex: !c.cert.is_public || !!c.cert.is_demo,
  });
});

router.get('/certificates', (req, res) => res.redirect(301, '/results'));

module.exports = router;
