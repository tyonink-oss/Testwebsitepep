'use strict';
// Certificate of Analysis as a vector PDF (A4). Rendered on request from the signed record,
// so company details entered later appear on every certificate automatically.
const PDFDocument = require('pdfkit');
const path = require('path');
const config = require('./config');
const { settings } = require('./db');
const { buildTrace, layout } = require('./chromatogram');
const qr = require('./qr');
const { fmtDate, fmtDateTime } = require('./util');

const FONT_DIR = path.join(config.ROOT, 'node_modules', '@fontsource');
const FONTS = {
  serif: path.join(FONT_DIR, 'instrument-serif/files/instrument-serif-latin-400-normal.woff'),
  serifItalic: path.join(FONT_DIR, 'instrument-serif/files/instrument-serif-latin-400-italic.woff'),
  sans: path.join(FONT_DIR, 'geist-sans/files/geist-sans-latin-400-normal.woff'),
  sansBold: path.join(FONT_DIR, 'geist-sans/files/geist-sans-latin-600-normal.woff'),
  mono: path.join(FONT_DIR, 'geist-mono/files/geist-mono-latin-400-normal.woff'),
};
const C = { ink: '#14110f', muted: '#6b655c', line: '#cfc8b9', faint: '#ebe6da', accent: '#0e5c56', warn: '#9a3b1e', paper: '#ffffff' };
const M = 48;            // page margin
const W = 595.28, H = 841.89;

// Geist has no glyphs for a few scientific symbols; keep the PDF free of missing-glyph boxes.
const safe = (s) => String(s ?? '').replace(/[−–]/g, '-').replace(/×/g, 'x').replace(/µ/g, 'u').replace(/[αβγ]/g, (m) => ({ 'α': 'alpha', 'β': 'beta', 'γ': 'gamma' }[m])).replace(/′/g, "'").replace(/≤/g, '<=').replace(/≥/g, '>=').replace(/°/g, ' deg').replace(/·/g, '-');

function label(doc, text, x, y, opts = {}) {
  doc.font('mono').fontSize(opts.size || 6.5).fillColor(opts.color || C.muted).text(safe(text).toUpperCase(), x, y, { characterSpacing: 0.8, lineBreak: false, ...opts });
}
function rule(doc, y, x1 = M, x2 = W - M, color = C.line, w = 0.6) {
  doc.moveTo(x1, y).lineTo(x2, y).lineWidth(w).strokeColor(color).stroke();
}
// Text set around a circle, one glyph at a time.
function circleText(doc, text, cx, cy, r, startDeg, sweepDeg, size) {
  doc.font('mono').fontSize(size);
  const chars = safe(text).toUpperCase().split('');
  const stepDeg = sweepDeg / chars.length;
  chars.forEach((ch, i) => {
    const a = (startDeg + stepDeg * (i + 0.5)) * Math.PI / 180;
    const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
    doc.save().translate(x, y).rotate((a * 180 / Math.PI) + 90);
    doc.text(ch, -doc.widthOfString(ch) / 2, -size / 2, { lineBreak: false });
    doc.restore();
  });
}
function seal(doc, cx, cy, r, brand, verdictShort, sample) {
  const col = sample ? C.muted : C.accent;
  doc.save();
  doc.strokeColor(col).fillColor(col);
  doc.circle(cx, cy, r).lineWidth(1.4).stroke();
  doc.circle(cx, cy, r - 3.5).lineWidth(0.5).stroke();
  doc.circle(cx, cy, r - 17).lineWidth(0.5).stroke();
  // fine radial ticks between the rings, like the knurled edge of an instrument dial
  for (let i = 0; i < 72; i++) {
    const a = (i * 5) * Math.PI / 180;
    const r1 = r - 17 - (i % 6 === 0 ? 6 : 3), r2 = r - 17;
    doc.moveTo(cx + r1 * Math.cos(a), cy + r1 * Math.sin(a)).lineTo(cx + r2 * Math.cos(a), cy + r2 * Math.sin(a)).lineWidth(0.4).stroke();
  }
  circleText(doc, `${brand} · certificate of analysis ·`, cx, cy, r - 10.5, -200, 220, 5.6);
  circleText(doc, sample ? 'sample record · sample record ·' : 'signed · timestamped · verifiable ·', cx, cy, r - 10.5, 30, 120, 5.6);
  doc.font('serif').fontSize(sample ? 13 : 15).text(sample ? 'Sample' : verdictShort, cx - 40, cy - (sample ? 12 : 13), { width: 80, align: 'center', lineBreak: false });
  doc.font('mono').fontSize(5.2).text(sample ? 'NOT A RESULT' : 'BATCH RECORD', cx - 40, cy + 6, { width: 80, align: 'center', characterSpacing: 0.8, lineBreak: false });
  doc.restore();
}
function drawQr(doc, text, x, y, size) {
  const { size: n, data } = qr.matrix(text);
  const quiet = 2, cell = size / (n + quiet * 2);
  doc.save().rect(x, y, size, size).fill('#ffffff');
  doc.fillColor(C.ink);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (data[r * n + c]) doc.rect(x + (c + quiet) * cell, y + (r + quiet) * cell, cell + 0.05, cell + 0.05).fill();
  }
  doc.restore();
}
function chromatogram(doc, hplc, x0, y0, w, h) {
  const trace = buildTrace(hplc);
  const L = layout(trace, w, h, { l: 34, r: 8, t: 8, b: 22 });
  doc.save().translate(x0, y0);
  doc.lineWidth(0.4).strokeColor(C.faint);
  for (const v of L.yTicks) doc.moveTo(L.pad.l, L.y(v)).lineTo(w - L.pad.r, L.y(v)).stroke();
  doc.strokeColor(C.line).lineWidth(0.6).moveTo(L.pad.l, L.pad.t).lineTo(L.pad.l, h - L.pad.b).lineTo(w - L.pad.r, h - L.pad.b).stroke();
  doc.font('mono').fontSize(5.5).fillColor(C.muted);
  for (const v of L.yTicks) doc.text(String(v), 0, L.y(v) - 3, { width: L.pad.l - 5, align: 'right', lineBreak: false });
  for (const t of L.xTicks) doc.text(String(t), L.x(t) - 10, h - L.pad.b + 5, { width: 20, align: 'center', lineBreak: false });
  doc.text('mAU', 0, 0, { lineBreak: false });
  doc.text('Retention time (min)', L.pad.l, h - 8, { width: w - L.pad.l - L.pad.r, align: 'center', lineBreak: false });
  doc.strokeColor(C.accent).lineWidth(0.8).lineJoin('round');
  trace.points.forEach(([t, v], i) => { const px = L.x(t), py = L.y(v); if (i) doc.lineTo(px, py); else doc.moveTo(px, py); });
  doc.stroke();
  const main = trace.peaks.find((p) => p.is_main);
  if (main) {
    doc.font('mono').fontSize(6).fillColor(C.ink).text(`RT ${main.rt.toFixed(2)} min  ·  ${main.area_pct.toFixed(2)} %`.replace('·', '-'), Math.min(L.x(main.rt) + 6, w - 110), L.pad.t + 2, { lineBreak: false });
  }
  doc.restore();
}
function table(doc, x, y, cols, rows, opts = {}) {
  const rowH = opts.rowH || 17;
  let cx = x;
  doc.font('mono').fontSize(6).fillColor(C.muted);
  for (const c of cols) { doc.text(c.title.toUpperCase(), cx, y, { width: c.w - 6, characterSpacing: 0.7, lineBreak: false, align: c.align || 'left' }); cx += c.w; }
  y += 11; rule(doc, y, x, x + cols.reduce((s, c) => s + c.w, 0), C.ink, 0.7);
  for (const row of rows) {
    cx = x;
    cols.forEach((c, i) => {
      const cell = row[i] ?? '';
      const isObj = typeof cell === 'object' && cell !== null;
      doc.font(c.font || 'sans').fontSize(c.size || 8).fillColor(isObj && cell.color ? cell.color : C.ink)
        .text(safe(isObj ? cell.text : cell), cx, y + 5, { width: c.w - 6, lineBreak: false, ellipsis: true, align: c.align || 'left' });
      cx += c.w;
    });
    y += rowH; rule(doc, y, x, x + cols.reduce((s, c) => s + c.w, 0), C.faint, 0.5);
  }
  return y;
}

function header(doc, S, data, verifyUrl, page) {
  doc.font('serif').fontSize(25).fillColor(C.ink).text(S.brand_name, M, M - 6, { lineBreak: false });
  label(doc, 'Certificate of Analysis', W - M - 220, M - 2, { width: 220, align: 'right', size: 7.5, color: C.ink });
  doc.font('mono').fontSize(11).fillColor(C.ink).text(data.id, W - M - 220, M + 9, { width: 220, align: 'right', lineBreak: false });
  label(doc, `Revision ${data.revision}  -  page ${page} of 2`, W - M - 220, M + 25, { width: 220, align: 'right' });
  rule(doc, M + 40, M, W - M, C.ink, 0.9);
}
function footer(doc, S, verifyUrl) {
  const company = S.company_name
    ? [S.company_name, S.company_address, S.company_reg && `Reg. ${S.company_reg}`, S.company_vat && `VAT ${S.company_vat}`].filter(Boolean).join('  -  ')
    : 'Company details coming soon';
  rule(doc, H - M - 24, M, W - M, C.line, 0.6);
  doc.font('sans').fontSize(7).fillColor(C.ink).text(`This certificate can be verified at ${verifyUrl.replace(/^https?:\/\//, '').replace(/\/verify\/.*$/, '/verify')}`, M, H - M - 17, { lineBreak: false });
  doc.font('sans').fontSize(6.5).fillColor(C.muted).text(safe(company), M, H - M - 7, { width: W - 2 * M, lineBreak: false, ellipsis: true });
}
function watermark(doc) {
  doc.save().translate(W / 2, H / 2).rotate(-32).font('sansBold').fontSize(46).fillColor('#9a3b1e').fillOpacity(0.09)
    .text('SAMPLE RECORD', -260, -40, { width: 520, align: 'center', lineBreak: false })
    .fontSize(15).text('GENERATED EXAMPLE DATA - NOT AN ANALYTICAL RESULT', -260, 14, { width: 520, align: 'center', lineBreak: false, characterSpacing: 1 });
  doc.restore();
}

// rev: one entry of loadCertificate().revisions; cert: the certificates row.
function certificatePdf({ rev, cert }) {
  const S = settings();
  const data = rev.data;
  const verifyUrl = `${config.BASE_URL}/verify/${data.id}`;
  const sample = !!data.sample_record;
  const revoked = cert.status === 'revoked';
  const R = data.results;
  const doc = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: true, info: { Title: `Certificate of Analysis ${data.id}`, Author: S.brand_name, Subject: `${data.product.name} batch ${data.batch.number}` } });
  for (const [name, file] of Object.entries(FONTS)) doc.registerFont(name, file);

  // ---------------- page 1 ----------------
  header(doc, S, data, verifyUrl, 1);
  let y = M + 58;
  label(doc, data.product.presentation ? `Product  -  ${data.product.presentation}` : 'Product', M, y);
  doc.font('serif').fontSize(34).fillColor(C.ink).text(safe(data.product.name), M, y + 9, { width: W - 2 * M - 150, lineBreak: false, ellipsis: true });
  // verdict block, right aligned
  const vx = W - M - 150;
  const vCol = revoked ? C.warn : sample ? C.muted : data.verdict === 'CONFIRMED' ? C.accent : C.warn;
  label(doc, 'Verdict', vx, y, { width: 150, align: 'right' });
  doc.font('sansBold').fontSize(15).fillColor(vCol).text(revoked ? 'REVOKED' : sample ? 'SAMPLE RECORD' : data.verdict, vx - 60, y + 12, { width: 210, align: 'right', lineBreak: false, characterSpacing: 0.6 });
  doc.font('sans').fontSize(7.5).fillColor(C.muted).text(sample ? 'Example data, not a measurement' : `Issued ${fmtDateTime(data.issued_at)}`, vx - 60, y + 31, { width: 210, align: 'right', lineBreak: false });
  y += 62;

  // identity grid
  const facts = [
    ['Batch number', data.batch.number, 'mono'], ['CAS number', data.product.cas || 'n/a', 'mono'], ['Molecular formula', data.product.formula || 'n/a', 'mono'],
    ['Molecular weight', data.product.mol_weight ? `${data.product.mol_weight.toFixed(2)} g/mol` : 'n/a', 'mono'],
    ['Manufactured', fmtDate(data.batch.manufactured_on) || 'n/a', 'sans'], ['Analysed', fmtDate(data.batch.tested_on) || 'n/a', 'sans'],
    ['Laboratory', data.laboratory.name || (sample ? 'None (sample record)' : 'Not stated'), 'sans'], ['Lab report no.', data.laboratory.report_no || 'n/a', 'mono'],
  ];
  const colW = (W - 2 * M) / 4;
  rule(doc, y, M, W - M, C.line);
  facts.forEach((f, i) => {
    const fx = M + (i % 4) * colW, fy = y + 9 + Math.floor(i / 4) * 34;
    label(doc, f[0], fx, fy);
    doc.font(f[2]).fontSize(9).fillColor(C.ink).text(safe(f[1]), fx, fy + 10, { width: colW - 10, lineBreak: false, ellipsis: true });
  });
  y += 78; rule(doc, y, M, W - M, C.line);

  // results
  y += 16;
  label(doc, 'Results', M, y, { size: 7.5, color: C.ink }); y += 16;
  const ok = (t) => ({ text: t, color: C.accent }), bad = (t) => ({ text: t, color: C.warn });
  const spec = data.specification;
  const rows = [];
  rows.push(['Purity', 'HPLC-UV, ' + data.hplc.wavelength_nm + ' nm, area %', `>= ${spec.purity_min_pct.toFixed(1)} %`, R.hplc_purity_pct !== null ? `${R.hplc_purity_pct.toFixed(2)} %` : 'n/a', R.hplc_purity_pct >= spec.purity_min_pct ? ok('Pass') : bad('Fail')]);
  rows.push(['Identity', 'LC-MS, average mass', R.ms.expected_da ? `${R.ms.expected_da.toFixed(2)} +/- ${spec.mass_tolerance_da} Da` : 'n/a', R.ms.observed_da !== null ? `${R.ms.observed_da.toFixed(2)} Da` : 'n/a', R.ms.result === 'Confirmed' ? ok('Confirmed') : bad(R.ms.result)]);
  if (R.content_mg !== null && R.label_mg) rows.push(['Content', 'HPLC vs. reference standard', `${R.label_mg} mg +/- ${spec.content_tolerance_pct} %`, `${R.content_mg.toFixed(2)} mg`, Math.abs(R.content_mg - R.label_mg) / R.label_mg * 100 <= spec.content_tolerance_pct ? ok('Pass') : bad('Fail')]);
  if (R.ms_purity_pct !== null) rows.push(['MS purity', 'LC-MS, TIC area %', 'Report', `${R.ms_purity_pct.toFixed(2)} %`, 'Reported']);
  rows.push(['Bacterial endotoxin', R.endotoxin.method, `<= ${spec.endotoxin_max_eu_mg.toFixed(1)} EU/mg`, R.endotoxin.value_eu_mg !== null ? `${R.endotoxin.below_loq ? '< ' : ''}${R.endotoxin.value_eu_mg.toFixed(2)} EU/mg` : 'n/a', R.endotoxin.result === 'Pass' ? ok('Pass') : R.endotoxin.result === 'Fail' ? bad('Fail') : R.endotoxin.result]);
  if (R.appearance) rows.push(['Appearance', 'Visual', 'Report', R.appearance, 'Reported']);
  const full = W - 2 * M;
  y = table(doc, M, y, [
    { title: 'Test', w: full * 0.19, font: 'sansBold' }, { title: 'Method', w: full * 0.28, size: 7.5 }, { title: 'Specification', w: full * 0.21, font: 'mono', size: 7.5 },
    { title: 'Result', w: full * 0.18, font: 'mono' }, { title: 'Status', w: full * 0.14, font: 'sansBold' },
  ], rows);

  // chromatogram
  y += 18;
  label(doc, 'HPLC chromatogram', M, y, { size: 7.5, color: C.ink });
  label(doc, 'Trace rendered from the integrated peak table of this record', M + 130, y + 0.5);
  y += 12;
  const chH = 168;
  chromatogram(doc, data.hplc, M, y, full, chH);
  y += chH + 12;

  // signature panel: seal, record facts, QR
  const py = H - M - 24 - 118;
  rule(doc, py - 10, M, W - M, C.line);
  seal(doc, M + 50, py + 54, 50, S.brand_name, data.verdict === 'CONFIRMED' ? 'Confirmed' : 'Reported', sample);
  const sx = M + 122;
  label(doc, 'Digital signature', sx, py + 4, { color: C.ink });
  doc.font('sans').fontSize(7.5).fillColor(C.muted).text('This document is a rendering of record ' + data.id + ', revision ' + data.revision + '. The record is signed with Ed25519 and can be checked against the live entry at any time.', sx, py + 16, { width: 250, lineGap: 1.5 });
  label(doc, 'SHA-256 of signed record', sx, py + 56);
  doc.font('mono').fontSize(6.3).fillColor(C.ink).text(rev.hash.slice(0, 32), sx, py + 66, { lineBreak: false }).text(rev.hash.slice(32), sx, py + 75, { lineBreak: false });
  label(doc, `Key ${rev.key_id}  -  signature`, sx, py + 90);
  doc.font('mono').fontSize(6.3).fillColor(C.ink).text(rev.signature.slice(0, 44), sx, py + 100, { lineBreak: false }).text(rev.signature.slice(44), sx, py + 109, { lineBreak: false });
  const qs = 92;
  drawQr(doc, verifyUrl, W - M - qs, py + 2, qs);
  label(doc, 'Scan to verify', W - M - qs, py + qs + 6, { width: qs, align: 'center', color: C.ink });
  doc.font('mono').fontSize(5.6).fillColor(C.muted).text(verifyUrl.replace(/^https?:\/\//, ''), W - M - qs - 60, py + qs + 16, { width: qs + 60, align: 'right', lineBreak: false });
  footer(doc, S, verifyUrl);
  if (sample) watermark(doc);

  // ---------------- page 2 ----------------
  doc.addPage({ size: 'A4', margin: 0 });
  header(doc, S, data, verifyUrl, 2);
  y = M + 58;
  label(doc, 'Integrated peaks', M, y, { size: 7.5, color: C.ink }); y += 16;
  const trace = buildTrace(data.hplc);
  y = table(doc, M, y, [
    { title: '#', w: 30, font: 'mono' }, { title: 'Retention time', w: 110, font: 'mono' }, { title: 'Area', w: 90, font: 'mono' }, { title: 'Height', w: 90, font: 'mono' }, { title: 'Assignment', w: full - 320 },
  ], trace.peaks.map((p, i) => [String(i + 1), `${p.rt.toFixed(2)} min`, `${p.area_pct.toFixed(2)} %`, `${p.height.toFixed(1)} mAU`, p.name || (p.is_main ? data.product.name : 'Unassigned')]), { rowH: 15 });

  y += 20; label(doc, 'Chromatographic conditions', M, y, { size: 7.5, color: C.ink }); y += 16;
  y = table(doc, M, y, [{ title: 'Parameter', w: 150, font: 'sansBold' }, { title: 'Value', w: full - 150, font: 'mono', size: 7.5 }], [
    ['Column', data.hplc.column], ['Mobile phase A', data.hplc.mobile_a], ['Mobile phase B', data.hplc.mobile_b], ['Gradient', data.hplc.gradient],
    ['Flow rate', `${data.hplc.flow_ml_min} mL/min`], ['Detection', `UV ${data.hplc.wavelength_nm} nm`], ['Run time', `${data.hplc.run_min} min`],
  ], { rowH: 15 });

  y += 20; label(doc, 'Mass spectrometry', M, y, { size: 7.5, color: C.ink }); y += 16;
  const msRows = [['Method', R.ms.method], ['Expected mass', R.ms.expected_da ? `${R.ms.expected_da.toFixed(2)} Da` : 'n/a'], ['Observed mass', R.ms.observed_da !== null ? `${R.ms.observed_da.toFixed(2)} Da` : 'n/a']];
  if (R.ms.expected_da && R.ms.observed_da !== null) msRows.push(['Mass error', `${(R.ms.observed_da - R.ms.expected_da >= 0 ? '+' : '')}${(R.ms.observed_da - R.ms.expected_da).toFixed(2)} Da`]);
  if (R.ms.ions.length) msRows.push(['Observed ions (m/z)', R.ms.ions.map((i) => `${i.label} ${i.mz.toFixed(2)}`).join('    ')]);
  y = table(doc, M, y, [{ title: 'Parameter', w: 150, font: 'sansBold' }, { title: 'Value', w: full - 150, font: 'mono', size: 7.5 }], msRows, { rowH: 15 });

  if (R.impurities.length) {
    y += 20; label(doc, 'Related impurities (LC-MS)', M, y, { size: 7.5, color: C.ink }); y += 16;
    y = table(doc, M, y, [{ title: 'Assignment', w: full - 220 }, { title: 'Mass shift', w: 110, font: 'mono' }, { title: 'Amount', w: 110, font: 'mono' }],
      R.impurities.map((i) => [i.name, i.shift_da !== null ? `${i.shift_da > 0 ? '+' : ''}${i.shift_da.toFixed(2)} Da` : 'n/a', `${i.pct.toFixed(2)} %`]), { rowH: 15 });
  }
  if (R.contaminants.length) {
    y += 20; label(doc, 'Contamination screen', M, y, { size: 7.5, color: C.ink }); y += 16;
    y = table(doc, M, y, [{ title: 'Analyte', w: 190, font: 'sansBold' }, { title: 'Note', w: full - 310, size: 7.5 }, { title: 'Result', w: 120, font: 'mono' }],
      R.contaminants.map((c) => [c.name, c.note, c.result === 'Detected' && c.concern ? bad('Detected') : c.result]), { rowH: 15 });
  }
  if (data.revision > 1 && data.change_note) {
    y += 20; label(doc, `Revision ${data.revision} note`, M, y, { size: 7.5, color: C.ink });
    doc.font('sans').fontSize(8).fillColor(C.ink).text(safe(data.change_note), M, y + 13, { width: full });
  }
  if (revoked) {
    doc.font('sansBold').fontSize(9).fillColor(C.warn).text(safe(`This certificate was revoked on ${fmtDate(cert.revoked_at)}. ${cert.revoke_reason || ''}`), M, H - M - 60, { width: full });
  }
  doc.font('sans').fontSize(7).fillColor(C.muted).text('For laboratory research use only. Not for human or veterinary use. Results relate only to the batch identified above.', M, H - M - 40, { width: full, lineBreak: false });
  footer(doc, S, verifyUrl);
  if (sample) watermark(doc);
  doc.end();
  return doc;
}

module.exports = { certificatePdf };
