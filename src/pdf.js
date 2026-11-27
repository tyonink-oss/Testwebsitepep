'use strict';
// Certificate of Analysis as a vector PDF (A4). Rendered on request from the signed record,
// so company details entered later appear on every certificate automatically.
// Light page for clean printing, same instrument language as the site: rails, brackets, dot-matrix numerals.
const PDFDocument = require('pdfkit');
const path = require('path');
const config = require('./config');
const { settings } = require('./db');
const { buildTrace, layout } = require('./chromatogram');
const qr = require('./qr');
const { fmtDate, fmtDateTime } = require('./util');

const FONT_DIR = path.join(config.ROOT, 'node_modules', '@fontsource');
const FONTS = {
  display: path.join(FONT_DIR, 'archivo/files/archivo-latin-700-normal.woff'),
  sans: path.join(FONT_DIR, 'geist-sans/files/geist-sans-latin-400-normal.woff'),
  sansBold: path.join(FONT_DIR, 'geist-sans/files/geist-sans-latin-600-normal.woff'),
  mono: path.join(FONT_DIR, 'geist-mono/files/geist-mono-latin-400-normal.woff'),
  dot: path.join(FONT_DIR, 'doto/files/doto-latin-900-normal.woff'),
};
const C = { ink: '#0b0f0e', muted: '#66736e', line: '#c9d0cc', faint: '#e7ebe9', sig: '#e2470f', paper: '#ffffff', panel: '#f4f6f5' };
const M = 46;
const W = 595.28, H = 841.89;
const FULL = W - 2 * M;

// The embedded fonts are Latin subsets; keep the PDF free of missing-glyph boxes.
const safe = (s) => String(s ?? '').replace(/[−–—]/g, '-').replace(/×/g, 'x').replace(/µ/g, 'u').replace(/[αβγδΔ]/g, (m) => ({ 'α': 'alpha', 'β': 'beta', 'γ': 'gamma', 'δ': 'delta', 'Δ': 'd' }[m])).replace(/′/g, "'").replace(/≤/g, '<=').replace(/≥/g, '>=').replace(/°/g, ' deg').replace(/·/g, '-').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/…/g, '...').replace(/→/g, '>');

function label(doc, text, x, y, opts = {}) {
  doc.font('mono').fontSize(opts.size || 6).fillColor(opts.color || C.muted).text(safe(text).toUpperCase(), x, y, { characterSpacing: 1, lineBreak: false, ...opts });
}
function rule(doc, y, x1 = M, x2 = W - M, color = C.line, w = 0.5) { doc.moveTo(x1, y).lineTo(x2, y).lineWidth(w).strokeColor(color).stroke(); }
// Dot-matrix numerals. The face draws "." as a cross, so the decimal point is set in the mono face.
function dotText(doc, text, x, y, size, color = C.ink, align = 'left', width = 0) {
  const parts = safe(text).split(/(\.)/).filter((p) => p !== '');
  const wOf = (p) => { doc.font(p === '.' ? 'mono' : 'dot').fontSize(p === '.' ? size * 0.9 : size); return doc.widthOfString(p); };
  const total = parts.reduce((s, p) => s + wOf(p), 0);
  let cx = align === 'right' ? x + width - total : align === 'center' ? x + (width - total) / 2 : x;
  for (const p of parts) {
    const w = wOf(p);
    doc.fillColor(color).text(p, cx, p === '.' ? y + size * 0.06 : y, { lineBreak: false });
    cx += w;
  }
  return total;
}
function brackets(doc, x, y, w, h, s = 7, color = C.sig) {
  doc.lineWidth(0.9).strokeColor(color);
  doc.moveTo(x, y + s).lineTo(x, y).lineTo(x + s, y).stroke();
  doc.moveTo(x + w - s, y + h).lineTo(x + w, y + h).lineTo(x + w, y + h - s).stroke();
}
function mark(doc, x, y, s, color, core) {
  const k = s * 0.3;
  doc.lineWidth(s * 0.075).strokeColor(color);
  doc.moveTo(x, y + k).lineTo(x, y).lineTo(x + k, y).stroke(); doc.moveTo(x + s - k, y).lineTo(x + s, y).lineTo(x + s, y + k).stroke();
  doc.moveTo(x + s, y + s - k).lineTo(x + s, y + s).lineTo(x + s - k, y + s).stroke(); doc.moveTo(x + k, y + s).lineTo(x, y + s).lineTo(x, y + s - k).stroke();
  doc.rect(x + s * 0.36, y + s * 0.36, s * 0.28, s * 0.28).fill(core);
}
function circleText(doc, text, cx, cy, r, startDeg, sweepDeg, size) {
  doc.font('mono').fontSize(size);
  const chars = safe(text).toUpperCase().split('');
  const stepDeg = sweepDeg / chars.length;
  chars.forEach((ch, i) => {
    const a = (startDeg + stepDeg * (i + 0.5)) * Math.PI / 180;
    doc.save().translate(cx + r * Math.cos(a), cy + r * Math.sin(a)).rotate((a * 180 / Math.PI) + 90);
    doc.text(ch, -doc.widthOfString(ch) / 2, -size / 2, { lineBreak: false });
    doc.restore();
  });
}
function seal(doc, cx, cy, r, brand, sample) {
  const col = sample ? C.muted : C.ink;
  doc.save().strokeColor(col).fillColor(col);
  doc.circle(cx, cy, r).lineWidth(1.2).stroke();
  doc.circle(cx, cy, r - 15).lineWidth(0.5).stroke();
  for (let i = 0; i < 120; i++) {
    const a = (i * 3) * Math.PI / 180, long = i % 10 === 0;
    const r1 = r - 15 - (long ? 6 : 3), r2 = r - 15;
    doc.moveTo(cx + r1 * Math.cos(a), cy + r1 * Math.sin(a)).lineTo(cx + r2 * Math.cos(a), cy + r2 * Math.sin(a)).lineWidth(long ? 0.7 : 0.35).stroke();
  }
  circleText(doc, `${brand} // certificate of analysis //`, cx, cy, r - 8.5, -205, 230, 5.2);
  circleText(doc, sample ? 'sample record // not a result //' : 'signed // timestamped // verifiable //', cx, cy, r - 8.5, 28, 124, 5.2);
  mark(doc, cx - 9, cy - 15, 18, col, sample ? C.muted : C.sig);
  doc.font('mono').fontSize(4.8).fillColor(col).text(sample ? 'SAMPLE RECORD' : 'ED25519 SIGNED', cx - 40, cy + 9, { width: 80, align: 'center', characterSpacing: 0.8, lineBreak: false });
  doc.restore();
}
function drawQr(doc, text, x, y, size) {
  const { size: n, data } = qr.matrix(text);
  const quiet = 2, cell = size / (n + quiet * 2);
  doc.save().rect(x, y, size, size).fill('#ffffff').fillColor(C.ink);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (data[r * n + c]) doc.rect(x + (c + quiet) * cell, y + (r + quiet) * cell, cell + 0.05, cell + 0.05).fill();
  doc.restore();
}
// 16 x 16 cells from the bits of the record hash, the same fingerprint as on the web page.
function fingerprint(doc, hashHex, x, y, size) {
  const bytes = Buffer.from(hashHex, 'hex'), cell = size / 16;
  for (let i = 0; i < 256; i++) {
    if ((bytes[i >> 3] >> (7 - (i & 7))) & 1) doc.rect(x + (i % 16) * cell, y + Math.floor(i / 16) * cell, cell * 0.82, cell * 0.82).fill(bytes[i >> 3] % 7 === 0 ? C.sig : C.ink);
  }
}
function chromatogram(doc, hplc, x0, y0, w, h) {
  const trace = buildTrace(hplc);
  const L = layout(trace, w, h, { l: 36, r: 10, t: 14, b: 24 });
  doc.save().translate(x0, y0);
  doc.rect(0, 0, w, h).fill(C.panel);
  doc.lineWidth(0.35).strokeColor(C.line);
  for (const v of L.yTicks) doc.moveTo(L.pad.l, L.y(v)).lineTo(w - L.pad.r, L.y(v)).stroke();
  for (const t of L.xTicks) doc.moveTo(L.x(t), L.pad.t).lineTo(L.x(t), h - L.pad.b).stroke();
  doc.strokeColor(C.ink).lineWidth(0.6).moveTo(L.pad.l, L.pad.t).lineTo(L.pad.l, h - L.pad.b).lineTo(w - L.pad.r, h - L.pad.b).stroke();
  doc.font('mono').fontSize(5.2).fillColor(C.muted);
  for (const v of L.yTicks) doc.text(String(v), 0, L.y(v) - 3, { width: L.pad.l - 5, align: 'right', lineBreak: false });
  for (const t of L.xTicks) doc.text(String(t), L.x(t) - 10, h - L.pad.b + 5, { width: 20, align: 'center', lineBreak: false });
  doc.text('mAU', 4, 3, { lineBreak: false });
  doc.text('RETENTION TIME (MIN)', L.pad.l, h - 9, { width: w - L.pad.l - L.pad.r, align: 'right', lineBreak: false, characterSpacing: 0.6 });
  doc.strokeColor(C.sig).lineWidth(0.9).lineJoin('round');
  trace.points.forEach(([t, v], i) => { const px = L.x(t), py = L.y(v); if (i) doc.lineTo(px, py); else doc.moveTo(px, py); });
  doc.stroke();
  const main = trace.peaks.find((p) => p.is_main);
  if (main) {
    const px = Math.min(L.x(main.rt) + 8, w - 120);
    label(doc, `RT ${main.rt.toFixed(2)} min`, px, L.pad.t + 4, { color: C.ink, size: 6 });
    label(doc, `${main.area_pct.toFixed(2)} % area`, px, L.pad.t + 13, { color: C.sig, size: 6 });
  }
  doc.restore();
  brackets(doc, x0, y0, w, h);
}
function table(doc, x, y, cols, rows, opts = {}) {
  const rowH = opts.rowH || 16;
  const width = cols.reduce((s, c) => s + c.w, 0);
  let cx = x;
  for (const c of cols) { label(doc, c.title, cx, y, { width: c.w - 6, align: c.align || 'left', size: 5.6 }); cx += c.w; }
  y += 10; rule(doc, y, x, x + width, C.ink, 0.7);
  for (const row of rows) {
    cx = x;
    cols.forEach((c, i) => {
      const cell = row[i] ?? '';
      const isObj = typeof cell === 'object' && cell !== null;
      doc.font(c.font || 'sans').fontSize(c.size || 7.6).fillColor(isObj && cell.color ? cell.color : C.ink)
        .text(safe(isObj ? cell.text : cell), cx, y + 4.5, { width: c.w - 6, height: 9, lineBreak: true, ellipsis: true, align: c.align || 'left' });
      cx += c.w;
    });
    y += rowH; rule(doc, y, x, x + width, C.faint, 0.5);
  }
  return y;
}

function frame(doc, S, data, verifyUrl, page, sample) {
  // side rails with measurement ticks
  doc.save().strokeColor(C.line).lineWidth(0.4);
  for (let y = 70; y < H - 40; y += 6) {
    const long = Math.round((y - 70) / 6) % 10 === 0;
    doc.moveTo(18, y).lineTo(18 + (long ? 9 : 4), y).stroke(); doc.moveTo(W - 18, y).lineTo(W - 18 - (long ? 9 : 4), y).stroke();
  }
  doc.restore();
  // header band
  doc.rect(0, 0, W, 50).fill(C.ink);
  mark(doc, M, 16, 18, '#ffffff', C.sig);
  doc.font('display').fontSize(13).fillColor('#ffffff').text(safe(S.brand_name).toUpperCase(), M + 28, 18.5, { characterSpacing: 1.2, lineBreak: false });
  label(doc, 'Certificate of analysis', W - M - 240, 13, { width: 240, align: 'right', color: '#aab5b0', size: 6 });
  doc.font('dot').fontSize(13).fillColor(C.sig).text(data.id, W - M - 240, 23, { width: 240, align: 'right', characterSpacing: 0.8, lineBreak: false });
  label(doc, `Revision ${data.revision}  //  page ${page} of 2`, M, 60, { size: 5.6 });
  label(doc, `Issued ${fmtDateTime(data.issued_at)}`, W - M - 240, 60, { width: 240, align: 'right', size: 5.6 });
  // footer
  const company = S.company_name ? [S.company_name, S.company_address, S.company_reg && `Reg. ${S.company_reg}`, S.company_vat && `VAT ${S.company_vat}`].filter(Boolean).join('  //  ') : 'Company details coming soon';
  rule(doc, H - 44, M, W - M, C.ink, 0.7);
  doc.font('sansBold').fontSize(6.8).fillColor(C.ink).text(`This certificate can be verified at ${verifyUrl.replace(/^https?:\/\//, '').replace(/\/verify\/.*$/, '/verify')}`, M, H - 37, { lineBreak: false });
  doc.font('sans').fontSize(6.2).fillColor(C.muted).text(safe(company), M, H - 27, { width: FULL, lineBreak: false, ellipsis: true });
  if (sample) {
    doc.save().translate(W / 2, H / 2).rotate(-32).font('display').fontSize(44).fillColor(C.sig).fillOpacity(0.1)
      .text('SAMPLE RECORD', -260, -40, { width: 520, align: 'center', lineBreak: false })
      .font('mono').fontSize(11).text('GENERATED EXAMPLE DATA // NOT AN ANALYTICAL RESULT', -260, 12, { width: 520, align: 'center', lineBreak: false, characterSpacing: 1 });
    doc.restore();
  }
}

// rev: one entry of loadCertificate().revisions; cert: the certificates row.
function certificatePdf({ rev, cert }) {
  const S = settings();
  const data = rev.data;
  const verifyUrl = `${config.BASE_URL}/verify/${data.id}`;
  const sample = !!data.sample_record;
  const revoked = cert.status === 'revoked';
  const R = data.results, X = data.sample;
  const doc = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: true, info: { Title: `Certificate of Analysis ${data.id}`, Author: S.brand_name, Subject: `${X.substance} ${X.sample_code}` } });
  for (const [name, file] of Object.entries(FONTS)) doc.registerFont(name, file);

  // ---------------- page 1 ----------------
  frame(doc, S, data, verifyUrl, 1, sample);
  let y = 84;
  label(doc, X.declared_amount ? `Sample  //  declared ${X.declared_amount}` : 'Sample', M, y);
  let nameSize = 30;
  doc.font('display');
  while (nameSize > 14 && doc.fontSize(nameSize).widthOfString(safe(X.substance).toUpperCase()) > FULL - 190) nameSize -= 1;
  doc.fontSize(nameSize).fillColor(C.ink).text(safe(X.substance).toUpperCase(), M, y + 11, { lineBreak: false });
  // verdict
  const vText = revoked ? 'REVOKED' : sample ? 'SAMPLE RECORD' : data.verdict === 'CONFIRMED' ? 'IDENTITY CONFIRMED' : 'NOT CONFIRMED';
  const vw = 176, vx = W - M - vw, vy = y + 2, vh = 34;
  if (sample && !revoked) {
    doc.save().dash(3, { space: 2 }).rect(vx, vy, vw, vh).lineWidth(0.8).strokeColor(C.sig).stroke().undash().restore();
    doc.font('display').fontSize(10.5).fillColor(C.sig).text(vText, vx, vy + 12, { width: vw, align: 'center', characterSpacing: 1, lineBreak: false });
  } else {
    const good = !revoked && data.verdict === 'CONFIRMED';
    doc.polygon([vx, vy], [vx + vw - 9, vy], [vx + vw, vy + 9], [vx + vw, vy + vh], [vx + 9, vy + vh], [vx, vy + vh - 9]).fill(good ? C.ink : C.sig);
    doc.rect(vx + 12, vy + 13.5, 7, 7).fill(good ? C.sig : C.ink);
    doc.font('display').fontSize(10.5).fillColor(good ? '#ffffff' : C.ink).text(vText, vx + 26, vy + 12, { characterSpacing: 1, lineBreak: false });
  }
  y += 58;

  // sample facts
  const facts = [
    ['Sample code', X.sample_code || 'n/a', 'mono'], ['CAS number', X.cas || 'n/a', 'mono'], ['Formula', X.formula || 'n/a', 'mono'], ['Molecular weight', X.mol_weight ? `${X.mol_weight.toFixed(2)} g/mol` : 'n/a', 'mono'],
    ['Received', fmtDate(X.received_on) || 'n/a', 'mono'], ['Analysed', fmtDate(X.analysed_on) || 'n/a', 'mono'], ['Lot (as declared)', X.lot || 'n/a', 'mono'], ['Manufacturer (as declared)', X.manufacturer || 'Not stated', 'sans'],
  ];
  const colW = FULL / 4;
  rule(doc, y, M, W - M, C.ink, 0.7);
  facts.forEach((f, i) => {
    const fx = M + (i % 4) * colW, fy = y + 8 + Math.floor(i / 4) * 30;
    label(doc, f[0], fx, fy, { size: 5.4 });
    doc.font(f[2]).fontSize(8.2).fillColor(C.ink).text(safe(f[1]), fx, fy + 9.5, { width: colW - 8, lineBreak: false, ellipsis: true });
  });
  y += 68; rule(doc, y, M, W - M, C.line);

  // key readouts
  y += 12;
  const tiles = [
    ['HPLC purity', R.hplc_purity_pct !== null ? R.hplc_purity_pct.toFixed(2) : 'n/a', '%', C.sig],
    ['Observed mass', R.ms.observed_da !== null ? R.ms.observed_da.toFixed(2) : 'n/a', 'Da', C.ink],
    ['Content', R.content_mg !== null ? R.content_mg.toFixed(2) : 'n/a', 'mg', C.ink],
    ['Endotoxin', R.endotoxin.value_eu_mg !== null ? `${R.endotoxin.below_loq ? '<' : ''}${R.endotoxin.value_eu_mg.toFixed(2)}` : 'n/a', R.endotoxin.value_eu_mg !== null ? 'EU/mg' : 'not ordered', C.ink],
  ];
  tiles.forEach((t, i) => {
    const tx = M + i * colW;
    if (i) doc.moveTo(tx - 6, y).lineTo(tx - 6, y + 50).lineWidth(0.5).strokeColor(C.line).stroke();
    label(doc, t[0], tx, y, { size: 5.6 });
    const w = dotText(doc, t[1], tx, y + 13, 25, t[3]);
    label(doc, t[2], tx + w + 5, y + 30, { size: 5.6 });
  });
  y += 62;

  // chromatogram
  label(doc, 'HPLC-UV chromatogram', M, y, { size: 6.4, color: C.ink });
  label(doc, data.hplc.trace_source === 'instrument' ? 'Instrument trace as exported' : 'Trace rendered from the integrated peak table of this record', M, y, { width: FULL, align: 'right', size: 5.4 });
  y += 11;
  chromatogram(doc, data.hplc, M, y, FULL, 150);
  y += 164;

  // results
  label(doc, 'Results', M, y, { size: 6.4, color: C.ink }); y += 13;
  const ok = (t) => ({ text: t, color: C.ink }), bad = (t) => ({ text: t, color: C.sig });
  const spec = data.specification;
  const rows = [];
  rows.push(['Purity', `HPLC-UV, ${data.hplc.wavelength_nm} nm, area %`, 'Report', R.hplc_purity_pct !== null ? `${R.hplc_purity_pct.toFixed(2)} %` : 'n/a', 'Reported']);
  rows.push(['Identity', 'LC-MS, average mass', R.ms.expected_da ? `${R.ms.expected_da.toFixed(2)} +/- ${spec.mass_tolerance_da} Da` : 'n/a', R.ms.observed_da !== null ? `${R.ms.observed_da.toFixed(2)} Da` : 'n/a', R.ms.result === 'Confirmed' ? ok('Confirmed') : bad(R.ms.result)]);
  if (R.content_mg !== null) rows.push(['Content', 'HPLC vs. reference standard', R.label_mg ? `Declared ${R.label_mg} mg` : 'Report', `${R.content_mg.toFixed(2)} mg`, R.label_mg ? `${(R.content_mg / R.label_mg * 100).toFixed(1)} % of label` : 'Reported']);
  if (R.ms_purity_pct !== null) rows.push(['MS purity', 'LC-MS, TIC area %', 'Report', `${R.ms_purity_pct.toFixed(2)} %`, 'Reported']);
  if (R.endotoxin.value_eu_mg !== null) rows.push(['Bacterial endotoxin', R.endotoxin.method, `Reference <= ${spec.endotoxin_max_eu_mg.toFixed(1)} EU/mg`, `${R.endotoxin.below_loq ? '< ' : ''}${R.endotoxin.value_eu_mg.toFixed(2)} EU/mg`, R.endotoxin.result === 'Fail' ? bad('Above reference') : R.endotoxin.result]);
  if (R.appearance) rows.push(['Appearance', 'Visual', 'Report', R.appearance, 'Reported']);
  y = table(doc, M, y, [
    { title: 'Test', w: FULL * 0.19, font: 'sansBold' }, { title: 'Method', w: FULL * 0.27, size: 7 }, { title: 'Reference', w: FULL * 0.22, font: 'mono', size: 6.8 },
    { title: 'Result', w: FULL * 0.17, font: 'mono', size: 7.2 }, { title: 'Status', w: FULL * 0.15, font: 'sansBold', size: 7 },
  ], rows, { rowH: 15 });

  // proof panel: seal, fingerprint, signature, QR
  const py = H - 44 - 112;
  rule(doc, py - 8, M, W - M, C.ink, 0.7);
  seal(doc, M + 46, py + 50, 46, S.brand_name, sample);
  fingerprint(doc, rev.hash, M + 108, py + 6, 62);
  label(doc, 'Record fingerprint', M + 108, py + 73, { size: 5 });
  label(doc, '256 bits of the hash', M + 108, py + 81, { size: 5 });
  const sx = M + 186;
  label(doc, 'Digital signature  //  Ed25519', sx, py + 4, { color: C.ink, size: 6 });
  doc.font('sans').fontSize(6.8).fillColor(C.muted).text(`This document is a print of record ${data.id}, revision ${data.revision}. The live record at the address below is the authority.`, sx, py + 15, { width: 214, lineGap: 1.2 });
  label(doc, 'SHA-256 of signed record', sx, py + 46, { size: 5.2 });
  doc.font('mono').fontSize(5.8).fillColor(C.ink).text(rev.hash.slice(0, 32), sx, py + 55, { lineBreak: false }).text(rev.hash.slice(32), sx, py + 63, { lineBreak: false });
  label(doc, `Key ${rev.key_id}  //  signature`, sx, py + 76, { size: 5.2 });
  doc.font('mono').fontSize(5.8).fillColor(C.ink).text(rev.signature.slice(0, 44), sx, py + 85, { lineBreak: false }).text(rev.signature.slice(44), sx, py + 93, { lineBreak: false });
  const qs = 84;
  drawQr(doc, verifyUrl, W - M - qs, py, qs);
  brackets(doc, W - M - qs - 3, py - 3, qs + 6, qs + 6);
  label(doc, 'Scan to verify', W - M - qs, py + qs + 7, { width: qs, align: 'center', color: C.ink, size: 5.6 });
  doc.font('mono').fontSize(5).fillColor(C.muted).text(verifyUrl.replace(/^https?:\/\//, ''), W - M - qs - 70, py + qs + 16, { width: qs + 70, align: 'right', lineBreak: false });

  // ---------------- page 2 ----------------
  doc.addPage({ size: 'A4', margin: 0 });
  frame(doc, S, data, verifyUrl, 2, sample);
  y = 84;
  const section = (title) => { label(doc, title, M, y, { size: 6.4, color: C.ink }); doc.rect(M - 10, y + 0.5, 5, 5).fill(C.sig); y += 13; };
  const trace = buildTrace(data.hplc);
  section('Integrated peaks');
  y = table(doc, M, y, [
    { title: '#', w: 28, font: 'mono' }, { title: 'Retention time', w: 105, font: 'mono' }, { title: 'Area', w: 85, font: 'mono' }, { title: 'Height', w: 90, font: 'mono' }, { title: 'Assignment', w: FULL - 308 },
  ], trace.peaks.map((p, i) => [String(i + 1), `${p.rt.toFixed(2)} min`, `${p.area_pct.toFixed(2)} %`, `${p.height.toFixed(1)} mAU`, p.name || (p.is_main ? X.substance : 'Unassigned')]), { rowH: 14 });

  y += 18; section('Chromatographic conditions');
  y = table(doc, M, y, [{ title: 'Parameter', w: 140, font: 'sansBold' }, { title: 'Value', w: FULL - 140, font: 'mono', size: 7 }], [
    ['Column', data.hplc.column], ['Mobile phase A', data.hplc.mobile_a], ['Mobile phase B', data.hplc.mobile_b], ['Gradient', data.hplc.gradient],
    ['Flow rate', `${data.hplc.flow_ml_min} mL/min`], ['Detection', `UV ${data.hplc.wavelength_nm} nm`], ['Run time', `${data.hplc.run_min} min`],
  ], { rowH: 14 });

  y += 18; section('Mass spectrometry');
  const msRows = [['Method', R.ms.method], ['Expected mass', R.ms.expected_da ? `${R.ms.expected_da.toFixed(2)} Da` : 'n/a'], ['Observed mass', R.ms.observed_da !== null ? `${R.ms.observed_da.toFixed(2)} Da` : 'n/a']];
  if (R.ms.expected_da && R.ms.observed_da !== null) msRows.push(['Mass error', `${(R.ms.observed_da - R.ms.expected_da >= 0 ? '+' : '')}${(R.ms.observed_da - R.ms.expected_da).toFixed(2)} Da`]);
  if (R.ms.ions.length) msRows.push(['Observed ions (m/z)', R.ms.ions.map((i) => `${i.label} ${i.mz.toFixed(2)}`).join('    ')]);
  y = table(doc, M, y, [{ title: 'Parameter', w: 140, font: 'sansBold' }, { title: 'Value', w: FULL - 140, font: 'mono', size: 7 }], msRows, { rowH: 14 });

  if (R.impurities.length) {
    y += 18; section('Related impurities (LC-MS)');
    y = table(doc, M, y, [{ title: 'Assignment', w: FULL - 210 }, { title: 'Mass shift', w: 105, font: 'mono' }, { title: 'Amount', w: 105, font: 'mono' }],
      R.impurities.map((i) => [i.name, i.shift_da !== null ? `${i.shift_da > 0 ? '+' : ''}${i.shift_da.toFixed(2)} Da` : 'n/a', `${i.pct.toFixed(2)} %`]), { rowH: 14 });
  }
  if (R.contaminants.length) {
    y += 18; section('Contamination screen');
    y = table(doc, M, y, [{ title: 'Analyte', w: 180, font: 'sansBold' }, { title: 'Note', w: FULL - 290, size: 7 }, { title: 'Result', w: 110, font: 'mono' }],
      R.contaminants.map((c) => [c.name, c.note, c.result === 'Detected' && c.concern ? bad('Detected') : c.result]), { rowH: 14 });
  }
  if (R.notes) { y += 18; section('Analyst notes'); doc.font('sans').fontSize(7.6).fillColor(C.ink).text(safe(R.notes), M, y, { width: FULL }); y = doc.y; }
  if (data.revision > 1 && data.change_note) { y += 18; section(`Revision ${data.revision} note`); doc.font('sans').fontSize(7.6).fillColor(C.ink).text(safe(data.change_note), M, y, { width: FULL }); }
  if (revoked) doc.font('sansBold').fontSize(8.5).fillColor(C.sig).text(safe(`This certificate was revoked on ${fmtDate(cert.revoked_at)}. ${cert.revoke_reason || ''}`), M, H - 96, { width: FULL });
  doc.font('sans').fontSize(6.6).fillColor(C.muted).text('Results relate only to the sample as received. Lot and manufacturer are stated as declared by the submitter and were not verified. This certificate is not a statement about safety or suitability for any use.', M, H - 68, { width: FULL });
  doc.end();
  return doc;
}

module.exports = { certificatePdf };
