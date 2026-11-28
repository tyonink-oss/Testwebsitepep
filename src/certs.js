'use strict';
// Test reports (certificates of analysis): a public ID with an append-only chain of Ed25519-signed revisions.
// What is signed is one canonical JSON document per revision. Schema /3 carries everything printed on the
// report sheet; older /2 payloads keep verifying and are mapped onto the same sheet when they are shown.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { get, all, run, tx, now, setting, settings, audit } = require('./db');
const { canonicalJson, newCertId, sha256, mulberry32, seedFrom } = require('./util');
const qr = require('./qr');
const { sheetTrace } = require('./chromatogram');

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

const SCHEMA = 'certificate-of-analysis/3';
const OUTCOMES = ['PASS', 'FAIL', 'INFO'];
// Reference values offered as defaults in the editor and used to read measurement-style input.
const SPEC = { purity_min_pct: 98.0, content_tolerance_pct: 10, endotoxin_max_eu_mg: 5.0, mass_tolerance_da: 1.0 };
const DEFAULT_CLIENT = 'Private customer';

// ---- small helpers ------------------------------------------------------------------------
const num = (v) => (v === '' || v === null || v === undefined || isNaN(Number(v)) ? null : Number(v));
const line = (v, n = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const para = (v, n = 1500) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').trim().slice(0, n);
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(new Date(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const day = (v) => (isDay(v) ? String(v) : '');
const f2 = (v) => Number(v).toFixed(2);
// "10 mg" -> 10. Other units (IU, mL) have no milligram label claim.
function labelMg(declared) {
  const m = /^\s*([\d.]+)\s*mg\b/i.exec(String(declared || ''));
  return m ? Number(m[1]) : null;
}
// The label claim with its unit as declared: "10 mg", "100 mg/mL", "20 mg per tablet". A blend ("5 mg + 5 mg")
// or another unit has none.
function labelClaim(declared) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(mg(?:\s*(?:\/|per)\s*[a-zµ]+)?)\s*$/i.exec(String(declared || ''));
  return m ? { value: Number(m[1]), unit: m[2].replace(/\s*\/\s*/, '/').replace(/\s+/g, ' ') } : null;
}
const trimNum = (n) => String(Math.round(n * 100) / 100);

// ---- result rows and their summary ----------------------------------------------------------
function normaliseRows(rows) {
  return (Array.isArray(rows) ? rows : []).map((r) => {
    const outcome = String((r && r.outcome) || '').toUpperCase();
    return { test: line(r && r.test, 80), method: line(r && r.method, 80), result: line(r && r.result, 120), specification: line(r && r.specification, 120), outcome: OUTCOMES.includes(outcome) ? outcome : 'INFO' };
  }).filter((r) => r.test || r.method || r.result || r.specification).slice(0, 60);
}

const PURITY_ROW = /^\s*((rp-)?hplc\s+|uv\s+)?purity\b/i;
const CONTENT_ROW = /^\s*(content|quantity|amount|assay|concentration|potency)\b/i;
const IDENTITY_ROW = /^\s*identity\b/i;
const VALUE = /^(\d+(?:\.\d+)?)\s*(.*)$/;
// A tile shows the value, not the sentence around it: "99.40 % (area normalisation)" -> "99.40 %",
// "Not quantified, below the LOQ" -> "Not quantified". Whatever remains is kept short.
const headline = (v) => { const t = String(v).split(/,\s|;|\s\(/)[0].trim() || String(v).trim(); return t.length > 22 ? `${t.slice(0, 21).replace(/\s+\S*$/, '')}…` : t; };
// One headline value from the rows that match: the value itself, the range of several values in the same
// unit ("98.61–99.12 %"), or a count. public/js/admin.js mirrors this for the live preview.
function tileValue(rows, re) {
  const hit = rows.filter((r) => re.test(r.test) && r.result).map((r) => headline(r.result));
  if (hit.length <= 1) return hit[0] || '';
  const parts = hit.map((v) => VALUE.exec(v));
  if (parts.every((m) => m && m[2] === parts[0][2])) {
    const sorted = parts.map((m) => m[1]).sort((a, b) => Number(a) - Number(b));
    const lo = sorted[0], hi = sorted[sorted.length - 1];
    return lo === hi ? hit[0] : `${lo}–${hi}${parts[0][2] ? ` ${parts[0][2]}` : ''}`;
  }
  return `${hit.length} values`;
}
// The summary on the sheet is never typed: it follows from the rows. One fail makes the report a fail.
function summarise(rows) {
  const fails = rows.filter((r) => r.outcome === 'FAIL').length;
  const methods = [];
  for (const r of rows) if (r.method && !methods.includes(r.method)) methods.push(r.method);
  const id = rows.find((r) => IDENTITY_ROW.test(r.test) && r.result);
  return { overall: fails ? 'FAIL' : 'PASS', fails, purity: tileValue(rows, PURITY_ROW), content: tileValue(rows, CONTENT_ROW), identified: id ? id.result.split(',')[0].trim().slice(0, 32) : '', methods };
}
// Plain numbers for listings (public results, dashboards) that sort and format on their own:
// the purity (the lowest one when a blend reports several) and the content of a single-substance sample.
function headlineNumbers(rows) {
  const values = (re, unit) => rows.filter((r) => re.test(r.test) && r.result)
    .map((r) => new RegExp(`^\\s*(\\d+(?:\\.\\d+)?)\\s*${unit}`, 'i').exec(r.result)).filter(Boolean).map((m) => Number(m[1]));
  const purity = values(PURITY_ROW, '%'), content = values(CONTENT_ROW, 'mg\\b');
  return { hplc_purity_pct: purity.length ? Math.min(...purity) : null, content_mg: content.length === 1 ? content[0] : null };
}

// ---- measurement-style input (schema /2 and scripts) -------------------------------------------
// Turns measurement input (purity, masses, endotoxin, peak table) into a normalised block. The peak table
// and the instrument trace of this block are what the chromatogram is drawn from.
function normaliseResults(input, sample) {
  const peaks = (input.peaks || []).map((p) => ({ rt: num(p.rt), area_pct: num(p.area_pct), name: String(p.name || '').trim() }))
    .filter((p) => p.rt !== null && p.area_pct !== null && p.area_pct > 0).sort((a, b) => a.rt - b.rt);
  const purity = num(input.hplc_purity_pct) ?? (peaks.length ? Math.max(...peaks.map((p) => p.area_pct)) : null);
  const expected = num(input.ms_expected) ?? (sample.mol_weight || null);
  const observed = num(input.ms_observed);
  const msResult = input.ms_result || (expected !== null && observed !== null && Math.abs(expected - observed) <= SPEC.mass_tolerance_da ? 'Confirmed' : 'Not confirmed');
  const endo = num(input.endotoxin_eu_mg);
  const results = {
    appearance: String(input.appearance || '').trim(),
    hplc_purity_pct: purity,
    ms_purity_pct: num(input.ms_purity_pct),
    content_mg: num(input.content_mg),
    label_mg: labelMg(sample.declared_amount), label_unit: (labelClaim(sample.declared_amount) || { unit: 'mg' }).unit,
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
      result: input.endotoxin_result || (endo === null ? 'Not tested' : endo <= SPEC.endotoxin_max_eu_mg ? 'Pass' : 'Fail'),
    },
    impurities: (input.impurities || []).map((i) => ({ name: String(i.name || '').trim(), shift_da: num(i.shift_da), pct: num(i.pct) })).filter((i) => i.name && i.pct !== null),
    contaminants: (input.contaminants || []).map((c) => ({ name: String(c.name || '').trim(), result: c.result === 'Detected' ? 'Detected' : 'Not detected', note: String(c.note || '').trim(), concern: !!c.concern })).filter((c) => c.name),
    notes: String(input.notes || '').trim().slice(0, 1000),
  };
  return { results, hplc: normaliseHplc(input) };
}

// The chromatogram block: conditions, integrated peaks and, when supplied, the exported trace [[minutes, mAU], ...].
function normaliseHplc(input) {
  const peaks = (input.peaks || []).map((p) => ({ rt: num(p.rt), area_pct: num(p.area_pct), name: String(p.name || '').trim().slice(0, 80) }))
    .filter((p) => p.rt !== null && p.area_pct !== null && p.area_pct > 0).sort((a, b) => a.rt - b.rt);
  const trace = Array.isArray(input.trace) ? input.trace.map((p) => [num(p[0]), num(p[1])]).filter((p) => p[0] !== null && p[1] !== null).slice(0, 6000) : [];
  return {
    column: String(input.hplc_column || 'C18, 150 × 4.6 mm, 3.5 µm'),
    mobile_a: String(input.hplc_mobile_a || '0.1 % TFA in water'),
    mobile_b: String(input.hplc_mobile_b || '0.1 % TFA in acetonitrile'),
    gradient: String(input.hplc_gradient || '5–65 % B over 15 min'),
    flow_ml_min: num(input.hplc_flow) ?? 1.0,
    wavelength_nm: num(input.hplc_wavelength) ?? 220,
    run_min: num(input.hplc_run_min) ?? (trace.length ? Math.ceil(trace[trace.length - 1][0]) : 20),
    peaks,
    trace_source: trace.length ? 'instrument' : 'peak-table',
    trace: trace.length ? trace : undefined,
    seed: num(input.seed) ?? seedFrom(JSON.stringify(peaks)),
  };
}
const hasChromatogram = (hplc) => !!hplc && ((Array.isArray(hplc.trace) && hplc.trace.length > 10) || (Array.isArray(hplc.peaks) && hplc.peaks.length > 0));

// The verdict of schema /2: the declared substance was found and no high-concern adulterant was detected.
function verdictFor(results) {
  const reasons = [];
  if (!results.ms || results.ms.result !== 'Confirmed') reasons.push('Identity of the declared substance not confirmed');
  for (const c of results.contaminants || []) if (c.concern && c.result === 'Detected') reasons.push(`${c.name} detected`);
  return { verdict: reasons.length ? 'NOT CONFIRMED' : 'CONFIRMED', reasons };
}

// A measurement block written out as result rows. Identity, endotoxin and the screens carry an outcome;
// purity and content are reported as found.
function rowsFromMeasurements(R, hplc) {
  const rows = [];
  if (R.ms && (R.ms.observed_da !== null || R.ms.expected_da !== null)) {
    rows.push({ test: 'Identity', method: 'LC-MS', result: R.ms.observed_da !== null ? `${f2(R.ms.observed_da)} Da` : 'Not measured',
      specification: R.ms.expected_da ? `${f2(R.ms.expected_da)} ± ${SPEC.mass_tolerance_da} Da` : 'Report', outcome: R.ms.result === 'Confirmed' ? 'PASS' : 'FAIL' });
  }
  if (R.hplc_purity_pct !== null && R.hplc_purity_pct !== undefined) rows.push({ test: 'Purity', method: `RP-HPLC, UV ${hplc && hplc.wavelength_nm ? hplc.wavelength_nm : 220} nm`, result: `${f2(R.hplc_purity_pct)} %`, specification: 'Report', outcome: 'INFO' });
  if (R.content_mg !== null && R.content_mg !== undefined) rows.push({ test: 'Content', method: 'RP-HPLC', result: `${f2(R.content_mg)} mg`, specification: R.label_mg ? `Declared ${R.label_mg} ${R.label_unit || 'mg'}` : 'Report', outcome: 'INFO' });
  if (R.ms_purity_pct !== null && R.ms_purity_pct !== undefined) rows.push({ test: 'MS purity', method: 'LC-MS (TIC)', result: `${f2(R.ms_purity_pct)} %`, specification: 'Report', outcome: 'INFO' });
  if (R.endotoxin && R.endotoxin.value_eu_mg !== null && R.endotoxin.value_eu_mg !== undefined) {
    rows.push({ test: 'Endotoxin', method: 'LAL', result: `${R.endotoxin.below_loq ? '< ' : ''}${f2(R.endotoxin.value_eu_mg)} EU/mg`,
      specification: `≤ ${Number(R.endotoxin.limit_eu_mg ?? SPEC.endotoxin_max_eu_mg).toFixed(1)} EU/mg`, outcome: R.endotoxin.result === 'Fail' ? 'FAIL' : 'PASS' });
  }
  for (const i of R.impurities || []) rows.push({ test: `Impurity: ${i.name}`, method: 'LC-MS', result: `${f2(i.pct)} %${i.shift_da !== null && i.shift_da !== undefined ? ` (${i.shift_da > 0 ? '+' : ''}${f2(i.shift_da)} Da)` : ''}`, specification: 'Report', outcome: 'INFO' });
  for (const c of R.contaminants || []) rows.push({ test: c.name, method: 'LC-MS screen', result: c.result, specification: 'Not detected', outcome: c.result === 'Detected' ? (c.concern ? 'FAIL' : 'INFO') : 'PASS' });
  if (R.appearance) rows.push({ test: 'Appearance', method: 'Visual', result: R.appearance, specification: 'Report', outcome: 'INFO' });
  return normaliseRows(rows);
}

// ---- the report as the editor and the scripts hand it in ---------------------------------------
// report: { title, order_no, task_no, d_ordered, d_received, d_analysed, d_issued, client, substance, declared_amount,
//           sample, manufacturer, batch, description, requested, rows[], comments, analyst, analyst_role, hplc }
const titleFor = (facts) => `${facts.substance || facts.test || 'Sample'}${facts.declared_amount ? ` (${facts.declared_amount})` : ''}`;
// The order ID is the key to an order (and to attaching it to an account), so a report never carries it:
// not as the order number, not as a sample code derived from it (ORD-XXXXX-1). Reports issued before
// this rule keep what they were signed with.
// /track reads an order ID in any spelling ("ORD-7VYK7", "ORD 7VYK7", "ord7vyk7", "7VYK7"), so the check does
// too. The five characters come from the order-ID alphabet (no 0, 1, I, L or O), so a word such as "ordinary"
// or "ordering" never looks like one. "ORD", a separator and five such characters is refused always; written
// together ("ORD7VYK7", but also the word "Ordnance") or as five characters alone (with or without separators)
// only when they name an existing order.
const ORDER_ID = /\bORD[^0-9A-Z]{1,3}[2-9A-HJKMNP-Z]{5}\b/i;
const ID_CHARS = /^[2-9A-HJKMNP-Z]{5}$/;
function holdsOrderId(value) {
  const s = String(value ?? '');
  if (ORDER_ID.test(s)) return true;
  const parts = s.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  const candidates = new Set();
  for (let i = 0; i < parts.length; i++) {
    let joined = '';
    for (let j = i; j < parts.length && joined.length < 8; j++) {
      joined += parts[j];
      const tail = joined.length === 5 ? joined : joined.length === 8 && joined.startsWith('ORD') ? joined.slice(3) : '';
      if (ID_CHARS.test(tail)) candidates.add(`ORD-${tail}`);
    }
  }
  if (!candidates.size) return false;
  const list = [...candidates];
  return !!get(`SELECT 1 AS x FROM orders WHERE order_no IN (${list.map(() => '?').join(',')}) LIMIT 1`, ...list);
}
const noOrderId = (v) => (holdsOrderId(v) ? '' : v);

function buildPayload({ publicId, revision, prevHash, issuedAt, isDemo, changeNote, facts, report }) {
  const rows = normaliseRows(report.rows);
  const received = day(report.d_received) || day(facts.received_on);
  const analysed = day(report.d_analysed) || day(facts.analysed_on);
  const substance = line(report.substance, 120) || facts.substance || facts.test || '';
  const declared = report.declared_amount !== undefined ? line(report.declared_amount, 40) : (facts.declared_amount || '');
  const sample = {
    substance, test: facts.test || substance, cas: facts.cas || '', formula: facts.formula || '', mol_weight: facts.mol_weight || null,
    declared_amount: declared,
    lot: report.batch !== undefined ? line(report.batch, 60) : (facts.lot || ''),
    manufacturer: report.manufacturer !== undefined ? line(report.manufacturer, 120) : (facts.manufacturer || ''),
    sample_code: noOrderId(facts.sample_code || ''), received_on: received, analysed_on: analysed,
    label: line(report.sample, 200) || titleFor({ substance, declared_amount: declared }),
    description: para(report.description, 600),
  };
  const summary = summarise(rows);
  const hplc = hasChromatogram(report.hplc) ? report.hplc : null;
  return {
    schema: SCHEMA,
    id: publicId,
    revision,
    previous_revision_hash: prevHash || null,
    issued_at: issuedAt,
    sample_record: !!isDemo,
    change_note: changeNote || '',
    title: line(report.title, 120) || titleFor(sample),
    numbers: { report: publicId, order: noOrderId(line(report.order_no, 40)), task: noOrderId(line(report.task_no, 40)), verification_key: publicId },
    dates: { ordered: day(report.d_ordered), received, analysed, issued: day(report.d_issued) || String(issuedAt).slice(0, 10) },
    client: line(report.client, 120) || DEFAULT_CLIENT,
    sample,
    tests_requested: para(report.requested, 600),
    results: { rows, ...headlineNumbers(rows) },
    summary,
    hplc,
    comments: para(report.comments, 1500),
    released_by: { name: line(report.analyst, 80), role: line(report.analyst_role, 80) },
    // Kept in the vocabulary of schema /2 for code that lists reports: CONFIRMED when no result row fails.
    verdict: summary.overall === 'PASS' ? 'CONFIRMED' : 'NOT CONFIRMED',
  };
}

// Measurement-style input, as scripts and older callers pass it, becomes a report with derived rows.
function reportFromMeasurements(input, facts, base = {}) {
  const { results, hplc } = normaliseResults(input || {}, facts);
  return {
    ...base,
    rows: rowsFromMeasurements(results, hplc),
    hplc: hasChromatogram(hplc) ? hplc : null,
    description: results.appearance || base.description || '',
    comments: results.notes || base.comments || '',
    requested: base.requested || (facts.test ? `${facts.test} analysis.` : ''),
  };
}

// Any stored payload as a report in editor form: the starting point of a correction.
function reportFromPayload(d) {
  if (d.schema === SCHEMA) {
    return {
      title: d.title, order_no: d.numbers.order, task_no: d.numbers.task,
      d_ordered: d.dates.ordered, d_received: d.dates.received, d_analysed: d.dates.analysed, d_issued: d.dates.issued,
      client: d.client, substance: d.sample.substance, declared_amount: d.sample.declared_amount, sample: d.sample.label, manufacturer: d.sample.manufacturer, batch: d.sample.lot,
      description: d.sample.description, requested: d.tests_requested, rows: d.results.rows.map((r) => ({ ...r })),
      comments: d.comments, analyst: d.released_by.name, analyst_role: d.released_by.role, hplc: d.hplc || null,
    };
  }
  const X = d.sample || {}, R = d.results || {};
  return {
    title: titleFor(X), order_no: X.order_ref || '', task_no: X.sample_code || '',
    d_ordered: '', d_received: day(X.received_on), d_analysed: day(X.analysed_on), d_issued: String(d.issued_at || '').slice(0, 10),
    client: DEFAULT_CLIENT, substance: X.substance || '', declared_amount: X.declared_amount || '', sample: titleFor(X), manufacturer: X.manufacturer || '', batch: X.lot || '',
    description: R.appearance || '', requested: X.test ? `${X.test} analysis.` : '',
    rows: rowsFromMeasurements(R, d.hplc), comments: R.notes || '', analyst: '', analyst_role: '',
    hplc: hasChromatogram(d.hplc) ? d.hplc : null,
  };
}

function appendRevision(certId, payloadObj, note) {
  const payload = canonicalJson(payloadObj);
  const hash = sha256(payload);
  run('INSERT INTO cert_revisions (certificate_id, rev, payload, hash, signature, key_id, issued_at, change_note) VALUES (?,?,?,?,?,?,?,?)',
    certId, payloadObj.revision, payload, hash, signPayload(payload), keyId, payloadObj.issued_at, note || '');
  return hash;
}

// The laboratory's own number for an order sample (S-XXXXXX), what a report prints as "Sample no.": given out when
// the order is marked received (src/orders.js), or the first time it is asked for on an older order.
const { labNumber } = require('./orders');

// Sample facts for a report, taken from the order sample and its test.
function sampleFromOrder(sampleId, dates = {}) {
  const s = get('SELECT s.*, o.order_no FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE s.id = ?', sampleId);
  if (!s) throw new Error('Sample not found');
  const t = s.test_id ? get('SELECT * FROM tests WHERE id = ?', s.test_id) : null;
  const received = get("SELECT at FROM order_events WHERE order_id = ? AND status = 'received' ORDER BY id DESC LIMIT 1", s.order_id);
  return {
    substance: dates.substance || s.test_name, test: s.test_name, cas: t ? t.cas : '', formula: t ? t.formula : '', mol_weight: t ? t.mol_weight : null,
    declared_amount: s.declared_amount, lot: s.lot, manufacturer: s.manufacturer, sample_code: labNumber(s.id),
    received_on: dates.received_on || (received ? received.at.slice(0, 10) : ''), analysed_on: dates.analysed_on || now().slice(0, 10),
  };
}

// Issue revision 1. Either sampleId (a real order sample) or a literal sample object (sample reports) is given,
// with the content as `report` (rows as on the sheet) or as measurement-style `input`.
function issueCertificate({ sampleId = null, sample = null, report = null, input = null, isDemo = false, isPublic = false, issuedAt, publicId, dates }) {
  return tx(() => {
    const facts = sampleId ? sampleFromOrder(sampleId, dates || {}) : sample;
    if (!facts) throw new Error('No sample given');
    const prefix = setting('cert_prefix') || config.CERT_PREFIX;
    let id = publicId && !get('SELECT 1 AS x FROM certificates WHERE public_id = ?', publicId) ? publicId : '';
    if (!id) do { id = newCertId(prefix); } while (get('SELECT 1 AS x FROM certificates WHERE public_id = ?', id));
    const at = issuedAt || now();
    const info = run('INSERT INTO certificates (public_id, sample_id, status, is_demo, is_public, created_at) VALUES (?,?,?,?,?,?)', id, sampleId, 'active', isDemo ? 1 : 0, isPublic ? 1 : 0, at);
    const content = report || reportFromMeasurements(input, facts, { task_no: facts.sample_code });
    const payload = buildPayload({ publicId: id, revision: 1, prevHash: null, issuedAt: at, isDemo, changeNote: '', facts, report: content });
    appendRevision(Number(info.lastInsertRowid), payload, 'Initial issue');
    return id;
  });
}

// A correction never edits history: it appends a new signed revision that points at the previous hash.
function reviseCertificate({ publicId, report = null, input = null, note, dates }) {
  return tx(() => {
    const cert = get('SELECT * FROM certificates WHERE public_id = ?', publicId);
    if (!cert) throw new Error('Certificate not found');
    if (cert.status === 'revoked') throw new Error('A revoked certificate cannot be revised');
    const last = get('SELECT * FROM cert_revisions WHERE certificate_id = ? ORDER BY rev DESC LIMIT 1', cert.id);
    const prev = JSON.parse(last.payload);
    const facts = { ...prev.sample, ...(cert.sample_id ? { sample_code: labNumber(cert.sample_id) || prev.sample.sample_code } : {}), ...(dates || {}) };
    const before = reportFromPayload(prev);
    const content = report || reportFromMeasurements(input, facts, { ...before, d_received: facts.received_on || before.d_received, d_analysed: facts.analysed_on || before.d_analysed });
    const payload = buildPayload({ publicId, revision: last.rev + 1, prevHash: last.hash, issuedAt: now(), isDemo: !!cert.is_demo, changeNote: note || '', facts, report: { ...content, d_issued: content.d_issued || before.d_issued } });
    appendRevision(cert.id, payload, note || 'Revision');
    return last.rev + 1;
  });
}

function revokeCertificate(publicId, reason) {
  run("UPDATE certificates SET status = 'revoked', revoked_at = ?, revoke_reason = ? WHERE public_id = ? AND status = 'active'", now(), String(reason || '').slice(0, 500), publicId);
}

// Lists a report in the public results, or takes it out again. Verification by ID works either way.
function setPublic(publicId, isPublic, actor = 'system', ip = '') {
  const cert = get('SELECT id, public_id, is_public FROM certificates WHERE public_id = ?', String(publicId || '').toUpperCase());
  if (!cert) return false;
  const flag = isPublic ? 1 : 0;
  if (cert.is_public !== flag) {
    run('UPDATE certificates SET is_public = ? WHERE id = ?', flag, cert.id);
    audit(actor, flag ? 'certificate.public' : 'certificate.private', 'certificate', cert.public_id, flag ? 'Listed in the public results' : 'Removed from the public results', ip);
  }
  return true;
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
  return { cert, revisions, current: revisions[revisions.length - 1], chainValid: revisions.every((r) => r.valid) };
}

// ---- the sheet ------------------------------------------------------------------------------
const sheetDate = (iso) => {
  if (!iso) return '';
  const d = new Date(String(iso).length === 10 ? `${iso}T00:00:00Z` : iso);
  return isNaN(d) ? String(iso) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};
// Rows marked INFO have no specification, so a pass says what it covers. public/js/admin.js mirrors this.
function verdictText(s, rows = []) {
  if (s.overall !== 'PASS') return `${s.fails} result${s.fails === 1 ? '' : 's'} outside specification.`;
  const info = rows.filter((r) => r.outcome === 'INFO').length;
  if (!info) return 'All results within specification.';
  return info === rows.length ? 'All results reported for information only; no specification applied.' : `All specified results within specification; ${info} reported for information only.`;
}
// A sentence as typed, ending in exactly one full stop (or its own ! or ?).
const sentence = (v) => { const t = String(v || '').replace(/\s+/g, ' ').trim(); return !t || /[.!?…]["'”’)\]]?$/.test(t) ? t : `${t}.`; };

const LEGACY_SAMPLE_CODE = /^SAMPLE-\d{1,3}$/i;
// Everything the report sheet prints, as one flat object, for any stored payload or an unsaved draft.
// The web page, the editor preview and the PDF all draw from this and nothing else.
function sheetModel(data, { isSample } = {}) {
  const r = reportFromPayload(data);
  const rows = normaliseRows(r.rows);
  let s = summarise(rows);
  // A /2 record could carry a verdict that was set by hand: a "not confirmed" stays a fail.
  if (data.schema !== SCHEMA && data.verdict && data.verdict !== 'CONFIRMED' && s.overall === 'PASS') s = { ...s, overall: 'FAIL', fails: Math.max(1, s.fails) };
  const released = data.schema === SCHEMA ? data.released_by : { name: '', role: '' };
  // The laboratory number kept with the sample (S-XXXXXX) identifies it on the report. It comes from the signed
  // sample record, so the editor cannot change it; a Task that only repeats it is not printed twice.
  // Sample data seeded by an older version carries "SAMPLE-01" there next to its Task "#S-0001": only the Task is printed.
  const code = data.sample && data.sample.sample_code;
  const sampleNo = (code && !ORDER_ID.test(code) && !/^ORD/i.test(code) && !LEGACY_SAMPLE_CODE.test(code) && line(code, 40)) || '';
  return {
    schema: data.schema || '', id: data.id || '', revision: data.revision || 1,
    isSample: isSample !== undefined ? !!isSample : !!data.sample_record,
    title: r.title, report_no: data.id || '', order_no: r.order_no || '', task_no: r.task_no && r.task_no !== sampleNo ? r.task_no : '', sample_no: sampleNo, vkey: data.id || '',
    d_ordered: sheetDate(r.d_ordered), d_received: sheetDate(r.d_received), d_analysed: sheetDate(r.d_analysed), d_issued: sheetDate(r.d_issued),
    client: r.client || DEFAULT_CLIENT, sample: r.sample || r.title, manufacturer: r.manufacturer || 'Not stated by the client', batch: r.batch || 'Not stated',
    substance: r.substance || '', declared_amount: r.declared_amount || '', sample_code: (data.sample && data.sample.sample_code) || '',
    description: r.description || '', requested: r.requested || '',
    rows, overall: s.overall, fails: s.fails, verdict_title: s.overall, verdict_text: verdictText(s, rows),
    t_purity: s.purity, t_content: s.content, t_identity: s.identified, t_methods: s.methods.join(', '),
    // The strip next to the result shows purity and content; a report without them (an ID-only test)
    // names what was identified instead. A cell without a value is not shown.
    show_identity: !!s.identified && (!s.purity || !s.content),
    comments: r.comments || '', analyst: released.name || '', analyst_role: released.role || '',
    hplc: hasChromatogram(r.hplc) ? r.hplc : null,
    change_note: data.change_note || '', issued_at: data.issued_at || '',
  };
}

const LEGAL = (brand) => `Issued for research and analytical purposes only. ${brand} does not sell, manufacture or distribute any compounds. Results relate only to the sample as received.`;
const { companyLine } = require('./company');
const verifyUrlOf = (id) => `${config.BASE_URL}/verify/${id}`;

// The `report` object of the sheet partial and the PDF: the sheet model plus what surrounds the data
// (brand, QR code, signature state, legal line). `state` is how this revision stands right now:
//   draft | valid | invalid | revoked | superseded
function sheetView(data, { cert = null, rev = null, latest = null, draft = false, open = false } = {}) {
  const S = settings();
  // The signed flag decides; the unsigned column can only add the marking, never take it away.
  const m = sheetModel(data, { isSample: !!data.sample_record || !!(cert && cert.is_demo) });
  const state = draft ? 'draft' : rev && !rev.valid ? 'invalid' : cert && cert.status === 'revoked' ? 'revoked' : rev && latest && rev.rev !== latest ? 'superseded' : 'valid';
  // A draft judges only the results entered so far: a row without a result has no outcome yet, and before the first
  // result there is no verdict at all ("Pending"), so an empty draft never looks like a pass. public/js/admin.js mirrors this.
  if (state === 'draft') {
    const entered = m.rows.filter((r) => r.result);
    const s = summarise(entered);
    Object.assign(m, { rows: m.rows.map((r) => (r.result ? r : { ...r, outcome: '' })), entered: entered.length, fails: s.fails },
      entered.length ? { overall: s.overall, verdict_title: s.overall, verdict_text: verdictText(s, entered) } : { overall: 'PENDING', verdict_title: 'Pending', verdict_text: 'No results entered yet.' });
  }
  const tags = [];
  if (m.isSample) tags.push({ kind: '', text: 'Sample report' });
  if (state === 'draft') tags.push({ kind: 'draft', text: 'Draft' });
  if (state === 'revoked') tags.push({ kind: 'bad', text: 'Revoked' });
  if (state === 'invalid') tags.push({ kind: 'bad', text: 'Not verified' });
  if (state === 'superseded') tags.push({ kind: 'old', text: `Revision ${rev.rev} of ${latest}` });
  const signature = state === 'draft' ? { ok: false, kind: 'wait', icon: 'pencil-line', text: 'Not signed yet · draft' }
    : state === 'invalid' ? { ok: false, kind: 'bad', icon: 'shield-alert', text: 'Signature check failed' }
    : state === 'revoked' ? { ok: false, kind: 'bad', icon: 'shield-off', text: 'Signed · revoked' }
    : { ok: true, kind: '', icon: 'shield-check', text: 'Digitally signed · valid' };
  const parts = ['Sample description', 'tests requested'].concat(m.hplc ? ['chromatogram'] : []).concat(['comments']);
  const verifyUrl = m.id ? verifyUrlOf(m.id) : '';
  const revoked_on = state === 'revoked' ? sheetDate(cert.revoked_at) : '';
  const revoke_reason = state === 'revoked' ? sentence(cert.revoke_reason) : '';
  // What a copy that is not a current, valid report says about itself: on the PDF and on a printed page.
  const notice = state === 'revoked' ? `This report was revoked${revoked_on ? ` on ${revoked_on}` : ''}. ${revoke_reason ? `Reason: ${revoke_reason} ` : ''}It must not be relied on.`
    : state === 'invalid' ? 'The signature of this report did not verify when this copy was made. Do not rely on it.'
    : state === 'superseded' ? `This is an earlier revision of the report. The current revision is at ${verifyUrl.replace(/^https?:\/\//, '')}.`
    : state === 'draft' ? 'Draft: this report has not been signed or published. It is a preview for the laboratory only.' : '';
  return {
    ...m, state, tags, signature, open, revoked_on, revoke_reason, notice,
    // the sheet and the PDF add ". " after the company line, so a name that ends in a full stop ("B.V.") keeps one
    brand: S.brand_name, company: companyLine(S).replace(/[\s.]+$/, ''), legal: LEGAL(S.brand_name),
    verifyUrl, verifyHost: `${config.BASE_URL.replace(/^https?:\/\//, '')}/verify`,
    qrSvg: verifyUrl ? qr.svg(verifyUrl, { fg: '#0c0d0b', bg: '#ffffff', quiet: 1 }) : '',
    trace: m.hplc ? sheetTrace(m.hplc, 900, 150) : null,
    moreLabel: `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`,
  };
}

// ---- the editor: defaults, presets, validation ---------------------------------------------------
const row = (test, method, result, specification, outcome = 'PASS') => ({ test, method, result, specification, outcome });
const PRESETS = {
  peptide: { label: 'Peptide standard', rows: [row('Identity', 'LC-MS', '', ''), row('Purity', 'RP-HPLC', '', `≥ ${SPEC.purity_min_pct.toFixed(1)} %`), row('Content', 'RP-HPLC', '', '')] },
  metals: { label: 'Heavy metals', rows: [row('Arsenic (As)', 'ICP-MS', 'Not detected', '≤ 1.5 ppm'), row('Cadmium (Cd)', 'ICP-MS', 'Not detected', '≤ 0.5 ppm'), row('Lead (Pb)', 'ICP-MS', 'Not detected', '≤ 1.0 ppm'), row('Mercury (Hg)', 'ICP-MS', 'Not detected', '≤ 0.5 ppm')] },
  endotoxin: { label: 'Endotoxin', rows: [row('Endotoxin', 'LAL', '', `< ${SPEC.endotoxin_max_eu_mg.toFixed(1)} EU/mg`)] },
  sterility: { label: 'Sterility', rows: [row('Sterility', 'Membrane filtration', 'No growth', 'No growth, 14 days')] },
};
// The rows an ordered add-on asks for.
const ADDON_ROWS = {
  endotoxin: PRESETS.endotoxin.rows,
  'heavy-metals': PRESETS.metals.rows,
  sterility: PRESETS.sterility.rows,
  'lcms-contamination': [row('MS purity', 'LC-MS (TIC)', '', 'Report', 'INFO')],
  tfa: [row('TFA content', 'Ion chromatography', '', 'Report', 'INFO')],
  fentanyl: [row('Fentanyl and analogues', 'LC-MS/MS', 'Not detected', 'Not detected')],
  ph: [row('pH', 'Potentiometric', '', 'Report', 'INFO')],
  variance: [row('Content, second vial', 'RP-HPLC', '', '')],
  chns: [row('Net peptide content', 'CHNS elemental analysis', '', 'Report', 'INFO')],
  'mm-purity': [row('Purity (m/m)', 'RP-HPLC, weighed sample', '', 'Report', 'INFO')],
};
// The content window around the label claim, in the unit declared: "10 mg" -> "9.0 – 11.0 mg", "100 mg/mL" -> "90.0 – 110.0 mg/mL".
const contentSpec = (declared) => {
  const claim = labelClaim(declared);
  if (!claim || !claim.value) return '';
  const tol = SPEC.content_tolerance_pct / 100;
  return `${trimNum(claim.value * (1 - tol)).replace(/^(\d+)$/, '$1.0')} – ${trimNum(claim.value * (1 + tol)).replace(/^(\d+)$/, '$1.0')} ${claim.unit}`;
};
// The rows a test asks for, results left empty: identity, purity and content plus one block per add-on.
function skeletonRows({ kind = 'substance', mol_weight = null, declared_amount = '', addons = [] } = {}) {
  const rows = kind === 'blind'
    ? [row('Identity', 'LC-MS', '', 'Report', 'INFO'), row('Purity', 'RP-HPLC', '', 'Report', 'INFO'), row('Content', 'RP-HPLC', '', 'Report', 'INFO')]
    : [row('Identity', 'LC-MS', '', mol_weight ? `${f2(mol_weight)} ± ${SPEC.mass_tolerance_da} Da` : ''), row('Purity', 'RP-HPLC', '', `≥ ${SPEC.purity_min_pct.toFixed(1)} %`), row('Content', 'RP-HPLC', '', contentSpec(declared_amount))];
  // Nothing is assumed for an order: every result is typed by the laboratory.
  for (const a of addons) for (const r of ADDON_ROWS[a.slug || a] || []) rows.push({ ...r, result: '' });
  return rows.map((r) => ({ ...r }));
}

const lastEvent = (orderId, status) => { const e = get('SELECT at FROM order_events WHERE order_id = ? AND status = ? ORDER BY id DESC LIMIT 1', orderId, status); return e ? e.at.slice(0, 10) : ''; };
// The editor's starting values for an order sample: everything the order already knows.
function reportDefaults(sampleId) {
  const s = get('SELECT s.*, o.order_no, o.created_at AS ordered_at, o.allow_public FROM order_samples s JOIN orders o ON o.id = s.order_id WHERE s.id = ?', sampleId);
  if (!s) return null;
  const t = s.test_id ? get('SELECT * FROM tests WHERE id = ?', s.test_id) : null;
  let addons = []; try { addons = JSON.parse(s.addons); } catch { /* no add-ons */ }
  const today = now().slice(0, 10);
  const facts = { substance: s.test_name, declared_amount: s.declared_amount };
  return {
    title: titleFor(facts), order_no: '', task_no: labNumber(s.id),
    d_ordered: s.ordered_at.slice(0, 10), d_received: lastEvent(s.order_id, 'received'),
    d_analysed: lastEvent(s.order_id, 'analysis_complete') || lastEvent(s.order_id, 'in_analysis') || today, d_issued: today,
    client: DEFAULT_CLIENT, substance: s.test_name, declared_amount: s.declared_amount || '', sample: titleFor(facts), manufacturer: s.manufacturer || '', batch: s.lot || '',
    description: '', requested: `${[`${s.test_name} test`].concat(addons.map((a) => a.name)).join(', ')}.`,
    rows: skeletonRows({ kind: t ? t.kind : 'substance', mol_weight: t ? t.mol_weight : null, declared_amount: s.declared_amount, addons }),
    comments: '', analyst: setting('report_released_by') || '', analyst_role: '', hplc: null,
  };
}

// What must be right before a report is signed. Returns sentences for the person filling in the form.
function validateReport(r, { revise = false, note = '' } = {}) {
  const errors = [];
  const rows = normaliseRows(r.rows);
  if (!line(r.title, 120)) errors.push('Enter the report title.');
  for (const [k, label] of [['order_no', 'Order'], ['task_no', 'Task']]) {
    if (holdsOrderId(r[k])) errors.push(`Clear the ${label} field: it holds an order ID. A report is public and the order ID opens the order, so it is never printed on a report.`);
  }
  // the order ID stays off every other line of the report as well, in whatever spelling
  const elsewhere = [['title', 'the report title'], ['client', 'Client'], ['batch', 'Batch / lot'], ['sample', 'Sample'], ['manufacturer', 'Manufacturer'], ['substance', 'Substance'], ['declared_amount', 'Declared amount'],
    ['description', 'Sample description'], ['requested', 'Tests requested'], ['comments', 'Comments'], ['analyst', 'Reviewed and released by'], ['analyst_role', 'Role or laboratory']]
    .filter(([k]) => holdsOrderId(r[k])).map(([, label]) => label);
  rows.forEach((x, i) => { if ([x.test, x.method, x.result, x.specification].some(holdsOrderId)) elsewhere.push(`result row ${i + 1}`); });
  if (r.hplc && Array.isArray(r.hplc.peaks) && r.hplc.peaks.some((p) => holdsOrderId(p.name))) elsewhere.push('the peak table');
  if (revise && holdsOrderId(note)) elsewhere.push('the correction note');
  if (elsewhere.length) errors.push(`Remove the order ID from ${elsewhere.join(', ')}. A report is public and the order ID opens the order, so it is never printed on a report.`);
  if (!rows.length) errors.push('Add at least one result row.');
  rows.forEach((x, i) => {
    if (!x.test) errors.push(`Result row ${i + 1} has no test name.`);
    else if (!x.result) errors.push(`Result row ${i + 1} (${x.test}) has no result. Fill it in or remove the row.`);
  });
  for (const [k, label] of [['d_ordered', 'ordered'], ['d_received', 'sample received'], ['d_analysed', 'analysed'], ['d_issued', 'issued']]) {
    if (r[k] && !isDay(r[k])) errors.push(`The date "${label}" is not a valid date.`);
  }
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  if (!isDay(r.d_analysed)) errors.push('Enter the date of analysis.');
  else if (r.d_analysed > tomorrow) errors.push('The date of analysis lies in the future.');
  if (isDay(r.d_received) && isDay(r.d_analysed) && r.d_received > r.d_analysed) errors.push('The sample cannot have been analysed before it was received.');
  if (isDay(r.d_ordered) && isDay(r.d_received) && r.d_ordered > r.d_received) errors.push('The sample cannot have been received before it was ordered.');
  if (!isDay(r.d_issued)) errors.push('Enter the date of issue.');
  else {
    if (r.d_issued > tomorrow) errors.push('The date of issue lies in the future.');
    if (isDay(r.d_analysed) && r.d_issued < r.d_analysed) errors.push('The report cannot be issued before the analysis.');
  }
  if (!line(r.analyst, 80)) errors.push('Enter who reviewed and released the report.');
  if (revise && !line(note, 300)) errors.push('Describe what was corrected. The note is published with the new revision.');
  return errors;
}

// ---- drafts ---------------------------------------------------------------------------------
// A report in progress is one JSON document per sample, kept in the settings table under the key
// "report_draft:<key>". That needs no schema change, lives in the same database file (and backup) as the
// orders, and is invisible to settings(), which only reads the known setting names.
const DRAFT_PREFIX = 'report_draft:';
const DRAFT_KEY = /^(sample-\d{1,12}|revise-[A-Z0-9-]{4,40}|new-[a-z0-9]{6,24})$/;
const drafts = {
  valid: (key) => DRAFT_KEY.test(String(key || '')),
  load(key) {
    if (!DRAFT_KEY.test(String(key || ''))) return null;
    const hit = get('SELECT value FROM settings WHERE key = ?', DRAFT_PREFIX + key);
    if (!hit) return null;
    try { const d = JSON.parse(hit.value); return d && typeof d === 'object' ? d : null; } catch { return null; }
  },
  save(key, draft) {
    if (!DRAFT_KEY.test(String(key || ''))) throw new Error('Bad draft key');
    run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', DRAFT_PREFIX + key, JSON.stringify(draft));
  },
  remove(key) { if (DRAFT_KEY.test(String(key || ''))) run('DELETE FROM settings WHERE key = ?', DRAFT_PREFIX + key); },
  list() {
    return all("SELECT key, value FROM settings WHERE key LIKE 'report_draft:%'").map((r) => {
      try { return { key: r.key.slice(DRAFT_PREFIX.length), ...JSON.parse(r.value) }; } catch { return null; }
    }).filter(Boolean);
  },
  // A stamp of the stored content: the confirm page carries it, so only what was shown can be published.
  stamp(key) { const hit = get('SELECT value FROM settings WHERE key = ?', DRAFT_PREFIX + key); return hit ? sha256(hit.value).slice(0, 24) : ''; },
};

// ---- sample data --------------------------------------------------------------------------
// Generates plausible values for SAMPLE reports only. These are never measurements; every report
// created from them is flagged sample_record and shown with a visible "Sample report" marking.
const IMPURITY_POOL = [
  { name: 'Oxidation', shift_da: 15.99 }, { name: 'Deamidation', shift_da: 0.98 }, { name: 'Des-Gly truncation', shift_da: -57.02 },
  { name: 'Acetylation', shift_da: 42.01 }, { name: 'Dehydration', shift_da: -18.01 }, { name: 'Incomplete deprotection (tBu)', shift_da: 56.06 },
  { name: 'Methylation', shift_da: 14.02 }, { name: 'Des-Ala truncation', shift_da: -71.04 },
];
// A peak table whose main peak has exactly the given area and whose minor peaks share the rest.
function samplePeaks(name, purity, seedStr) {
  const rnd = mulberry32(seedFrom(seedStr));
  const r2 = (v) => Math.round(v * 100) / 100;
  const mainRt = r2(5.4 + (seedFrom(name) % 760) / 100);
  const nImp = 2 + Math.floor(rnd() * 3);
  let rest = r2(100 - purity);
  const peaks = [{ rt: mainRt, area_pct: purity, name }];
  const pool = IMPURITY_POOL.slice().sort(() => rnd() - 0.5).slice(0, nImp);
  pool.forEach((imp, i) => {
    const share = i === nImp - 1 ? rest : r2(Math.max(0.03, rest * (0.3 + rnd() * 0.4)));
    rest = r2(rest - share);
    if (share <= 0) return;
    const side = rnd() < 0.5 ? -1 : 1;
    peaks.push({ rt: r2(Math.min(18.2, Math.max(2.2, mainRt + side * (0.35 + rnd() * 1.9)))), area_pct: share, name: imp.name, shift_da: imp.shift_da });
  });
  return peaks;
}
function sampleInput(sample, seedStr) {
  const rnd = mulberry32(seedFrom(seedStr));
  const r2 = (v) => Math.round(v * 100) / 100;
  const purity = r2(98.05 + rnd() * 1.8);
  const peaks = samplePeaks(sample.substance, purity, `${seedStr}:peaks`);
  const mw = sample.mol_weight || 1000;
  const observed = r2(mw + (rnd() - 0.5) * 0.5);
  const claim = labelClaim(sample.declared_amount), label = claim ? claim.value : null;
  return {
    appearance: 'White lyophilised powder',
    hplc_purity_pct: purity,
    content_mg: label ? r2(label * (0.93 + rnd() * 0.14)) : null,
    ms_expected: mw, ms_observed: observed,
    endotoxin_eu_mg: r2(0.04 + rnd() * 0.42),
    peaks: peaks.map((p) => ({ rt: p.rt, area_pct: p.area_pct, name: p.name })),
    seed: seedFrom(`${seedStr}:trace`),
  };
}
// Example rows for the editor: the skeleton of the test, filled with generated values.
function sampleReport(facts, seedStr, addons = []) {
  const g = sampleInput(facts, seedStr);
  const rows = skeletonRows({ kind: 'substance', mol_weight: facts.mol_weight, declared_amount: facts.declared_amount, addons });
  const claim = labelClaim(facts.declared_amount), label = claim ? claim.value : null;
  for (const r of rows) {
    if (r.test === 'Identity') { r.result = `${facts.substance}, ${f2(g.ms_observed)} Da`; if (!r.specification) { r.specification = 'Report'; r.outcome = 'INFO'; } }
    else if (r.test === 'Purity') r.result = `${f2(g.hplc_purity_pct)} %`;
    else if (r.test === 'Content') { r.result = g.content_mg !== null ? `${f2(g.content_mg)} ${claim.unit}` : 'Not quantified'; if (!label) { r.specification = 'Report'; r.outcome = 'INFO'; } }
    else if (r.test === 'Endotoxin') r.result = `${f2(g.endotoxin_eu_mg)} EU/mg`;
    else if (!r.result) r.result = 'Example value';
  }
  return { rows, hplc: normaliseHplc(g), description: exampleDescription(facts.declared_amount, g.appearance) };
}
// The example description follows the form the declared unit implies: per mL is a solution, per tablet or capsule is
// a solid dose, anything else the usual powder.
function exampleDescription(declared, appearance) {
  const unit = ((labelClaim(declared) || {}).unit || '').toLowerCase();
  if (/(\/|per )ml$/.test(unit)) return 'Clear, colourless solution in a sealed glass vial. One vial received; 1 mL taken for analysis.';
  if (/(\/|per )(tab|tablet)$/.test(unit)) return 'White tablets in a sealed container. Two tablets received; both ground and pooled for analysis.';
  if (/(\/|per )(cap|caps|capsule)$/.test(unit)) return 'Hard capsules in a sealed container. Two capsules received; contents pooled for analysis.';
  return `${appearance} in a sealed glass vial. One vial received.`;
}

module.exports = {
  SCHEMA, SPEC, OUTCOMES, PRESETS, DEFAULT_CLIENT, publicKeyPem, keyId, checkSignature,
  issueCertificate, reviseCertificate, revokeCertificate, setPublic, loadCertificate, buildPayload,
  sheetModel, sheetView, sheetDate, companyLine, reportFromPayload, reportDefaults, validateReport, skeletonRows, normaliseRows, summarise,
  normaliseResults, normaliseHplc, hasChromatogram, rowsFromMeasurements, verdictFor, sampleFromOrder, labelMg, labelClaim, titleFor,
  sampleInput, samplePeaks, sampleReport, drafts, labNumber, holdsOrderId, sentence,
};
