'use strict';
// Certificates: a public ID with an append-only chain of Ed25519-signed revisions.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { get, all, run, tx, now, setting } = require('./db');
const { canonicalJson, newCertId, sha256, mulberry32, seedFrom } = require('./util');

// ---- signing key --------------------------------------------------------------------------
const KEY_FILE = path.join(config.DATA_DIR, 'keys', 'certificate-signing-key.pem');
let privateKey;
if (process.env.CERT_SIGNING_KEY_PEM) {
  privateKey = crypto.createPrivateKey(process.env.CERT_SIGNING_KEY_PEM.replace(/\\n/g, '\n'));
} else {
  if (!fs.existsSync(KEY_FILE)) {
    const pair = crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(KEY_FILE, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  }
  privateKey = crypto.createPrivateKey(fs.readFileSync(KEY_FILE));
}
const publicKey = crypto.createPublicKey(privateKey);
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
const keyId = sha256(publicKey.export({ type: 'spki', format: 'der' })).slice(0, 16);

const signPayload = (payload) => crypto.sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64');
function checkSignature(payload, signature) {
  try { return crypto.verify(null, Buffer.from(payload, 'utf8'), publicKey, Buffer.from(signature, 'base64')); } catch { return false; }
}

// ---- specification ------------------------------------------------------------------------
const SPEC = { purity_min_pct: 98.0, content_tolerance_pct: 10, endotoxin_max_eu_mg: 5.0, mass_tolerance_da: 1.0 };

function verdictFor(results, product) {
  const reasons = [];
  if (!(results.hplc_purity_pct >= SPEC.purity_min_pct)) reasons.push(`HPLC purity below ${SPEC.purity_min_pct.toFixed(1)} %`);
  if (results.ms && results.ms.result !== 'Confirmed') reasons.push('Identity not confirmed by MS');
  if (results.endotoxin && results.endotoxin.result !== 'Pass') reasons.push('Endotoxin above limit');
  for (const c of results.contaminants || []) if (c.concern && c.result === 'Detected') reasons.push(`${c.name} detected`);
  return { verdict: reasons.length ? 'OUT OF SPECIFICATION' : 'CONFIRMED', reasons };
}

// Turns raw form input / generated values into the normalised results block that gets signed.
function normaliseResults(input, product, variant) {
  const num = (v) => (v === '' || v === null || v === undefined || isNaN(Number(v)) ? null : Number(v));
  const peaks = (input.peaks || []).map((p) => ({ rt: num(p.rt), area_pct: num(p.area_pct), name: String(p.name || '').trim() }))
    .filter((p) => p.rt !== null && p.area_pct !== null && p.area_pct > 0).sort((a, b) => a.rt - b.rt);
  const purity = num(input.hplc_purity_pct) ?? (peaks.length ? Math.max(...peaks.map((p) => p.area_pct)) : null);
  const expected = num(input.ms_expected) ?? (product.mol_weight || null);
  const observed = num(input.ms_observed);
  const msResult = input.ms_result || (expected !== null && observed !== null && Math.abs(expected - observed) <= SPEC.mass_tolerance_da ? 'Confirmed' : 'Not confirmed');
  const endo = num(input.endotoxin_eu_mg);
  const results = {
    appearance: String(input.appearance || '').trim(),
    hplc_purity_pct: purity,
    ms_purity_pct: num(input.ms_purity_pct),
    content_mg: num(input.content_mg),
    label_mg: variant && variant.amount_mg ? variant.amount_mg : null,
    ms: {
      method: String(input.ms_method || 'LC-MS (ESI+), deconvoluted average mass'),
      expected_da: expected, observed_da: observed,
      ions: (input.ms_ions || []).map((i) => ({ label: String(i.label), mz: num(i.mz) })).filter((i) => i.mz !== null),
      result: msResult,
    },
    endotoxin: {
      method: String(input.endotoxin_method || 'LAL, kinetic chromogenic'),
      value_eu_mg: endo,
      below_loq: !!input.endotoxin_below_loq,
      limit_eu_mg: SPEC.endotoxin_max_eu_mg,
      result: input.endotoxin_result || (endo !== null && endo <= SPEC.endotoxin_max_eu_mg ? 'Pass' : endo === null ? 'Not tested' : 'Fail'),
    },
    impurities: (input.impurities || []).map((i) => ({ name: String(i.name || '').trim(), shift_da: num(i.shift_da), pct: num(i.pct) }))
      .filter((i) => i.name && i.pct !== null),
    contaminants: (input.contaminants || []).map((c) => ({ name: String(c.name || '').trim(), result: c.result === 'Detected' ? 'Detected' : 'Not detected', note: String(c.note || '').trim(), concern: !!c.concern }))
      .filter((c) => c.name),
  };
  const hplc = {
    column: String(input.hplc_column || 'C18, 150 × 4.6 mm, 3.5 µm'),
    mobile_a: String(input.hplc_mobile_a || '0.1 % TFA in water'),
    mobile_b: String(input.hplc_mobile_b || '0.1 % TFA in acetonitrile'),
    gradient: String(input.hplc_gradient || '5–65 % B over 15 min'),
    flow_ml_min: num(input.hplc_flow) ?? 1.0,
    wavelength_nm: num(input.hplc_wavelength) ?? 220,
    run_min: num(input.hplc_run_min) ?? 20,
    peaks,
    seed: num(input.seed) ?? seedFrom(JSON.stringify(peaks)),
  };
  return { results, hplc };
}

function buildPayload({ publicId, revision, prevHash, issuedAt, product, variant, batch, lab, isDemo, results, hplc, changeNote }) {
  const v = verdictFor(results, product);
  return {
    schema: 'certificate-of-analysis/1',
    id: publicId,
    revision,
    previous_revision_hash: prevHash || null,
    issued_at: issuedAt,
    sample_record: !!isDemo,
    change_note: changeNote || '',
    product: {
      name: product.name, cas: product.cas || '', formula: product.formula || '', mol_weight: product.mol_weight || null,
      sequence: product.sequence || '', sku: variant ? variant.sku : '', presentation: variant ? variant.label : '',
    },
    batch: { number: batch.batch_no, manufactured_on: batch.manufactured_on || '', tested_on: batch.tested_on || '' },
    laboratory: { name: lab.name || '', report_no: lab.report_no || '', accreditation: lab.accreditation || '' },
    specification: SPEC,
    results,
    hplc,
    verdict: v.verdict,
    verdict_reasons: v.reasons,
  };
}

function appendRevision(certRow, payloadObj, note) {
  const payload = canonicalJson(payloadObj);
  const hash = sha256(payload);
  run('INSERT INTO cert_revisions (certificate_id, rev, payload, hash, signature, key_id, issued_at, change_note) VALUES (?,?,?,?,?,?,?,?)',
    certRow.id, payloadObj.revision, payload, hash, signPayload(payload), keyId, payloadObj.issued_at, note || '');
  return hash;
}

// Issue the first revision of a new certificate for a batch.
function issueCertificate({ batchId, input, lab, isDemo = false, issuedAt }) {
  return tx(() => {
    const batch = get('SELECT * FROM batches WHERE id = ?', batchId);
    if (!batch) throw new Error('Batch not found');
    const product = get('SELECT * FROM products WHERE id = ?', batch.product_id);
    const variant = batch.variant_id ? get('SELECT * FROM variants WHERE id = ?', batch.variant_id) : null;
    const prefix = setting('cert_prefix') || config.CERT_PREFIX;
    let publicId;
    do { publicId = newCertId(prefix); } while (get('SELECT 1 AS x FROM certificates WHERE public_id = ?', publicId));
    const at = issuedAt || now();
    const info = run('INSERT INTO certificates (public_id, batch_id, status, is_demo, created_at) VALUES (?,?,?,?,?)', publicId, batchId, 'active', isDemo ? 1 : 0, at);
    const cert = { id: Number(info.lastInsertRowid), public_id: publicId };
    const { results, hplc } = normaliseResults(input, product, variant);
    const payload = buildPayload({ publicId, revision: 1, prevHash: null, issuedAt: at, product, variant, batch, lab, isDemo, results, hplc, changeNote: '' });
    appendRevision(cert, payload, 'Initial issue');
    return publicId;
  });
}

// A correction never edits history: it appends a new signed revision that points at the previous hash.
function reviseCertificate({ publicId, input, lab, note }) {
  return tx(() => {
    const cert = get('SELECT * FROM certificates WHERE public_id = ?', publicId);
    if (!cert) throw new Error('Certificate not found');
    if (cert.status === 'revoked') throw new Error('A revoked certificate cannot be revised');
    const last = get('SELECT * FROM cert_revisions WHERE certificate_id = ? ORDER BY rev DESC LIMIT 1', cert.id);
    const batch = get('SELECT * FROM batches WHERE id = ?', cert.batch_id);
    const product = get('SELECT * FROM products WHERE id = ?', batch.product_id);
    const variant = batch.variant_id ? get('SELECT * FROM variants WHERE id = ?', batch.variant_id) : null;
    const { results, hplc } = normaliseResults(input, product, variant);
    const payload = buildPayload({ publicId, revision: last.rev + 1, prevHash: last.hash, issuedAt: now(), product, variant, batch, lab, isDemo: !!cert.is_demo, results, hplc, changeNote: note || '' });
    appendRevision(cert, payload, note || 'Revision');
    return last.rev + 1;
  });
}

function revokeCertificate(publicId, reason) {
  run("UPDATE certificates SET status = 'revoked', revoked_at = ?, revoke_reason = ? WHERE public_id = ? AND status = 'active'", now(), String(reason || '').slice(0, 500), publicId);
}

// Loads a certificate with every revision re-verified against the public key and the hash chain.
function loadCertificate(publicId) {
  const cert = get('SELECT * FROM certificates WHERE public_id = ?', publicId);
  if (!cert) return null;
  const rows = all('SELECT * FROM cert_revisions WHERE certificate_id = ? ORDER BY rev ASC', cert.id);
  let prevHash = null;
  const revisions = rows.map((r) => {
    const hashOk = sha256(r.payload) === r.hash;
    const sigOk = checkSignature(r.payload, r.signature);
    let data = null;
    try { data = JSON.parse(r.payload); } catch { /* reported as invalid below */ }
    const chainOk = !!data && (data.previous_revision_hash || null) === prevHash && data.id === cert.public_id && data.revision === r.rev;
    prevHash = r.hash;
    return { rev: r.rev, issued_at: r.issued_at, change_note: r.change_note, hash: r.hash, signature: r.signature, key_id: r.key_id, payload: r.payload, data, valid: hashOk && sigOk && chainOk, hashOk, sigOk, chainOk };
  });
  const batch = get('SELECT * FROM batches WHERE id = ?', cert.batch_id);
  const product = batch ? get('SELECT * FROM products WHERE id = ?', batch.product_id) : null;
  return { cert, revisions, current: revisions[revisions.length - 1], batch, product, chainValid: revisions.every((r) => r.valid) };
}

// Current certificate for a product: newest active certificate on a current batch.
function currentForProduct(productId) {
  const row = get(`SELECT c.public_id FROM certificates c JOIN batches b ON b.id = c.batch_id
    WHERE b.product_id = ? AND c.status = 'active' ORDER BY b.is_current DESC, b.tested_on DESC, c.id DESC LIMIT 1`, productId);
  return row ? loadCertificate(row.public_id) : null;
}

// ---- sample data --------------------------------------------------------------------------
// Generates plausible values for SAMPLE records only. These are never measurements; every record
// created from them is flagged sample_record and rendered with a visible "Sample record" marking.
const IMPURITY_POOL = [
  { name: 'Oxidation', shift_da: 15.99 }, { name: 'Deamidation', shift_da: 0.98 }, { name: 'Des-Gly truncation', shift_da: -57.02 },
  { name: 'Acetylation', shift_da: 42.01 }, { name: 'Dehydration', shift_da: -18.01 }, { name: 'Incomplete deprotection (tBu)', shift_da: 56.06 },
  { name: 'Methylation', shift_da: 14.02 }, { name: 'Des-Ala truncation', shift_da: -71.04 },
];
function sampleInput(product, variant, seedStr) {
  const rnd = mulberry32(seedFrom(seedStr));
  const r2 = (v) => Math.round(v * 100) / 100;
  const purity = r2(98.72 + rnd() * 1.17);
  const mainRt = r2(5.4 + (seedFrom(product.slug) % 760) / 100);
  const nImp = 2 + Math.floor(rnd() * 3);
  let rest = r2(100 - purity);
  const peaks = [{ rt: mainRt, area_pct: purity, name: product.name }];
  const pool = IMPURITY_POOL.slice().sort(() => rnd() - 0.5).slice(0, nImp);
  const impurities = [];
  pool.forEach((imp, i) => {
    const share = i === nImp - 1 ? rest : r2(Math.max(0.03, rest * (0.3 + rnd() * 0.4)));
    rest = r2(rest - share);
    if (share <= 0) return;
    const side = rnd() < 0.5 ? -1 : 1;
    const rt = r2(Math.min(18.2, Math.max(2.2, mainRt + side * (0.35 + rnd() * 1.9))));
    peaks.push({ rt, area_pct: share, name: imp.name });
    impurities.push({ name: imp.name, shift_da: imp.shift_da, pct: share });
  });
  const mw = product.mol_weight || 1000;
  const observed = r2(mw + (rnd() - 0.5) * 0.5);
  const charges = mw > 3500 ? [3, 4, 5] : mw > 1500 ? [2, 3, 4] : mw > 700 ? [1, 2] : [1];
  const label = variant && variant.amount_mg ? variant.amount_mg : null;
  const endo = r2(0.04 + rnd() * 0.42);
  return {
    appearance: 'White lyophilised powder',
    hplc_purity_pct: purity,
    ms_purity_pct: r2(purity - rnd() * 0.6),
    content_mg: label ? r2(label * (0.985 + rnd() * 0.075)) : null,
    ms_expected: mw, ms_observed: observed,
    ms_ions: charges.map((z) => ({ label: `[M+${z > 1 ? z : ''}H]${z > 1 ? z : ''}+`, mz: r2((observed + z * 1.00728) / z) })),
    endotoxin_eu_mg: endo,
    impurities,
    contaminants: [
      { name: 'Trifluoroacetate (TFA)', result: rnd() < 0.7 ? 'Detected' : 'Not detected', note: 'Counter-ion from purification', concern: false },
      { name: 'tert-Butyl adducts (tBu)', result: 'Not detected', note: 'Synthesis protecting-group residual', concern: false },
      { name: 'Fentanyl and analogues', result: 'Not detected', note: 'Adulterant screen', concern: true },
    ],
    peaks,
    seed: seedFrom(seedStr + ':trace'),
  };
}

module.exports = {
  SPEC, publicKeyPem, keyId, checkSignature, issueCertificate, reviseCertificate, revokeCertificate,
  loadCertificate, currentForProduct, sampleInput, normaliseResults, verdictFor,
};
