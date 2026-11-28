'use strict';
// The test report as a vector PDF (A4 portrait). It is drawn on request from the same `report` object
// as the web sheet (certs.sheetView), so the two never disagree and company details entered later
// appear on every report. One page for a normal report; the results table flows onto further pages.
// Each part of the page is one function in SECTIONS: change the order or the geometry there.
const PDFDocument = require('pdfkit');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const certs = require('./certs');
const qr = require('./qr');

const FONT_DIR = path.join(config.ROOT, 'node_modules', '@fontsource');
const FONTS = {
  sans: path.join(FONT_DIR, 'geist-sans/files/geist-sans-latin-400-normal.woff'),
  medium: path.join(FONT_DIR, 'geist-sans/files/geist-sans-latin-500-normal.woff'),
  bold: path.join(FONT_DIR, 'geist-sans/files/geist-sans-latin-600-normal.woff'),
  mono: path.join(FONT_DIR, 'geist-mono/files/geist-mono-latin-500-normal.woff'),
};
const C = { ink: '#0c0d0b', ink2: '#454842', muted: '#777a73', line: '#d6d9d0', soft: '#f4f5f2', lime: '#c6f92c', green: '#17794f', greenWash: '#e6f2ec', red: '#c2331f', white: '#ffffff' };
const W = 595.28, H = 841.89, M = 40, FULL = W - 2 * M;
const FOOT = 58;                                        // space kept free at the bottom of every page
const BOTTOM = H - FOOT;

// The logo is drawn from the paths of the site's own logo partial.
const LOGO = (() => {
  try {
    const svg = fs.readFileSync(path.join(config.ROOT, 'src', 'views', 'partials', 'logo.njk'), 'utf8');
    const box = (/viewBox="([\d.\s-]+)"/.exec(svg) || [])[1].trim().split(/\s+/).map(Number);
    const paths = {};
    for (const m of svg.matchAll(/<path class="(lg-\w+)"[^>]*? d="([^"]+)"/g)) paths[m[1]] = m[2];
    return paths['lg-sq'] && paths['lg-ck'] && paths['lg-wd'] ? { box, paths } : null;
  } catch { return null; }
})();
function drawLogo(doc, x, y, height, brand) {
  if (!LOGO) { doc.font('bold').fontSize(height * 0.8).fillColor(C.ink).text(brand, x, y, { lineBreak: false }); return; }
  const [bx, by, bw, bh] = LOGO.box;
  const s = height / bh;
  doc.save().translate(x, y).scale(s).translate(-bx, -by);
  doc.path(LOGO.paths['lg-sq']).fill(C.ink);
  doc.path(LOGO.paths['lg-ck']).fill(C.lime);
  doc.path(LOGO.paths['lg-wd']).fill(C.ink, 'even-odd');
  doc.restore();
  return bw * s;
}

// ---- text ---------------------------------------------------------------------------------
// The embedded faces are Latin subsets. A character the mono face lacks (≤ ≥) is set in the sans face;
// what neither has is written out, so the PDF never shows a missing-glyph box.
const SPELL = { 'α': 'alpha', 'β': 'beta', 'γ': 'gamma', 'δ': 'delta', 'Δ': 'delta ', 'μ': 'µ', '′': "'", '″': '"', '−': '-', '‑': '-', ' ': ' ', ' ': ' ', '→': '>', '←': '<', '✓': 'yes', '✗': 'no', '℃': '°C' };
function fontFor(doc, name, text) {
  doc.font(name);
  const f = doc._font && doc._font.font;
  if (name === 'mono' && f && f.hasGlyphForCodePoint) for (const ch of text) if (!f.hasGlyphForCodePoint(ch.codePointAt(0))) return 'medium';
  return name;
}
function clean(doc, value) {
  let s = String(value ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '');
  s = Array.from(s).map((ch) => SPELL[ch] ?? ch).join('');
  doc.font('sans');
  const f = doc._font && doc._font.font;
  if (f && f.hasGlyphForCodePoint) s = Array.from(s).map((ch) => (ch === '\n' || f.hasGlyphForCodePoint(ch.codePointAt(0)) ? ch : '?')).join('');
  return s;
}
// Sets one run of text and returns its height.
function put(doc, value, x, y, { font = 'sans', size = 8.5, color = C.ink, width, align = 'left', spacing = 0, upper = false, lineGap = 1.2 } = {}) {
  let s = clean(doc, value);
  if (upper) s = s.toUpperCase();
  doc.font(fontFor(doc, font, s)).fontSize(size).fillColor(color);
  const opts = { width, align, characterSpacing: spacing, lineGap, lineBreak: width !== undefined };
  doc.text(s, x, y, opts);
  return width !== undefined ? doc.heightOfString(s, opts) : size * 1.2;
}
function measure(doc, value, { font = 'sans', size = 8.5, width, spacing = 0, lineGap = 1.2 } = {}) {
  const s = clean(doc, value);
  doc.font(fontFor(doc, font, s)).fontSize(size);
  return doc.heightOfString(s, { width, characterSpacing: spacing, lineGap });
}
function widthOf(doc, value, { font = 'sans', size = 8.5, spacing = 0, upper = false } = {}) {
  let s = clean(doc, value);
  if (upper) s = s.toUpperCase();
  doc.font(fontFor(doc, font, s)).fontSize(size);
  return doc.widthOfString(s, { characterSpacing: spacing });
}
const label = (doc, value, x, y, opts = {}) => put(doc, value, x, y, { font: 'mono', size: 6, color: C.muted, spacing: 0.55, upper: true, ...opts });
const rule = (doc, y, x1 = M, x2 = W - M, color = C.line, w = 0.6) => { doc.moveTo(x1, y).lineTo(x2, y).lineWidth(w).strokeColor(color).stroke(); };
const vrule = (doc, x, y1, y2, color = C.line, w = 0.6) => { doc.moveTo(x, y1).lineTo(x, y2).lineWidth(w).strokeColor(color).stroke(); };

function drawQr(doc, text, x, y, size) {
  const { size: n, data } = qr.matrix(text);
  const quiet = 2, cell = size / (n + quiet * 2);
  doc.save().rect(x, y, size, size).fill(C.white).fillColor(C.ink);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (data[r * n + c]) doc.rect(x + (c + quiet) * cell, y + (r + quiet) * cell, cell + 0.05, cell + 0.05).fill();
  doc.restore();
}
function outcomeBadge(doc, outcome, xRight, y) {
  const w = 34, h = 11;
  const x = xRight - w;
  if (outcome === 'FAIL') doc.rect(x, y, w, h).fill(C.red);
  else if (outcome === 'PASS') doc.rect(x, y, w, h).fill(C.greenWash);
  else doc.rect(x, y, w, h).fill(C.soft);
  put(doc, outcome, x, y + 2.6, { font: 'bold', size: 6.2, color: outcome === 'FAIL' ? C.white : outcome === 'PASS' ? C.green : C.ink2, width: w, align: 'center', spacing: 0.5 });
}

// ---- sections (each takes the page cursor y and returns the new one) ---------------------------
function header(doc, R, y) {
  doc.rect(M, y, FULL, 3).fill(C.ink);
  y += 15;
  drawLogo(doc, M, y, 19, R.brand);
  label(doc, 'Certificate of analysis', W - M - 240, y - 1, { width: 240, align: 'right' });
  const no = R.report_no || 'Assigned on publish';
  const noW = widthOf(doc, no, { font: 'mono', size: 10 });
  put(doc, no, W - M - noW, y + 8.5, { font: 'mono', size: 10 });
  let tx = W - M - noW - 8;
  for (const t of R.tags.slice().reverse()) {
    const tw = widthOf(doc, t.text, { font: 'mono', size: 5.8, spacing: 0.5, upper: true }) + 10;
    tx -= tw;
    if (t.kind === 'bad') doc.rect(tx, y + 8.6, tw, 10.5).fill(C.red);
    else doc.rect(tx, y + 8.6, tw, 10.5).fillAndStroke(t.kind ? C.white : C.lime, C.ink);
    put(doc, t.text, tx + 5, y + 11.3, { font: 'mono', size: 5.8, color: t.kind === 'bad' ? C.white : C.ink, spacing: 0.5, upper: true });
    tx -= 5;
  }
  y += 31;
  rule(doc, y);
  return y;
}

// Shown only when this copy must not be read as a current, valid report.
function notice(doc, R, y) {
  const text = R.state === 'revoked' ? `This report was revoked${R.revoked_on ? ` on ${R.revoked_on}` : ''}. ${R.revoke_reason ? `Reason: ${R.revoke_reason}. ` : ''}It must not be relied on.`
    : R.state === 'invalid' ? 'The signature of this report did not verify when this copy was made. Do not rely on it.'
    : R.state === 'superseded' ? `This is an earlier revision of the report. The current revision is at ${R.verifyUrl.replace(/^https?:\/\//, '')}.`
    : R.state === 'draft' ? 'Draft: this report has not been signed or published. It is a preview for the laboratory only.' : '';
  if (!text) return y;
  const bad = R.state === 'revoked' || R.state === 'invalid';
  const h = measure(doc, text, { font: 'medium', size: 8, width: FULL - 20 }) + 11;
  doc.rect(M, y + 8, FULL, h).lineWidth(0.8).fillAndStroke(bad ? '#fbe4df' : C.soft, bad ? C.red : C.ink);
  put(doc, text, M + 10, y + 13.5, { font: 'medium', size: 8, color: bad ? C.red : C.ink, width: FULL - 20 });
  return y + h + 8;
}

function titleStrip(doc, R, y) {
  // result strip, right
  const cells = [{ label: 'Result', value: R.verdict_title, box: true }];
  if (R.show_identity) cells.push({ label: 'Identified', value: R.t_identity });
  if (R.t_purity) cells.push({ label: 'Purity', value: R.t_purity });
  if (R.t_content) cells.push({ label: 'Content', value: R.t_content });
  const padX = 12, stripH = 38;
  for (const c of cells) c.w = Math.max(c.box ? 62 : 54, widthOf(doc, c.value, { font: 'bold', size: c.box ? 15 : 12.5 }) + padX * 2);
  const stripW = cells.reduce((s, c) => s + c.w, 0);
  const sx = W - M - stripW, sy = y + 14;
  let cx = sx;
  for (const c of cells) {
    if (c.box) doc.rect(cx, sy, c.w, stripH).fill(R.overall === 'FAIL' ? C.red : C.green);
    label(doc, c.label, cx + padX, sy + 7, { color: c.box ? '#e3efe8' : C.muted });
    put(doc, c.value, cx + padX, sy + 16.5, { font: 'bold', size: c.box ? 15 : 12.5, color: c.box ? C.white : C.ink });
    if (!c.box && cx > sx) vrule(doc, cx, sy, sy + stripH);
    cx += c.w;
  }
  doc.rect(sx, sy, stripW, stripH).lineWidth(0.6).strokeColor(C.line).stroke();

  // title and numbers, left
  const tw = FULL - stripW - 18;
  let size = 20;
  while (size > 12 && measure(doc, R.title, { font: 'bold', size, width: tw }) > size * 2.6) size -= 1;
  const th = put(doc, R.title, M, y + 13, { font: 'bold', size, width: tw, lineGap: 0 });
  let iy = y + 13 + th + 4, ix = M;
  const ids = [['Order', R.order_no], ['Task', R.task_no], ['Issued', R.d_issued]].filter((p) => p[1]);
  for (const [k, v] of ids) {
    put(doc, k, ix, iy, { size: 8, color: C.ink2 });
    ix += widthOf(doc, k, { size: 8 }) + 3.5;
    put(doc, v, ix, iy + 0.4, { font: 'mono', size: 7.6 });
    ix += widthOf(doc, v, { font: 'mono', size: 7.6 }) + 13;
  }
  y = Math.max(iy + 12, sy + stripH) + 13;
  rule(doc, y);
  return y;
}

const COLS = [{ key: 'test', title: 'Test', w: 0.25, font: 'bold' }, { key: 'method', title: 'Method', w: 0.2, color: C.ink2 }, { key: 'result', title: 'Result', w: 0.25, font: 'mono', size: 8 }, { key: 'specification', title: 'Specification', w: 0.19, font: 'mono', size: 7.6, color: C.ink2 }, { key: 'outcome', title: 'Outcome', w: 0.11 }];
function resultsHead(doc, y, continued) {
  label(doc, continued ? 'Results, continued' : 'Results', M, y);
  y += 13;
  let x = M;
  for (const c of COLS) { label(doc, c.title, x, y, { width: c.w * FULL - (c.key === 'outcome' ? 0 : 8), align: c.key === 'outcome' ? 'right' : 'left', size: 5.8 }); x += c.w * FULL; }
  y += 10;
  rule(doc, y, M, W - M, C.ink, 1);
  return y;
}
function results(doc, R, y, page) {
  y = resultsHead(doc, y + 12, false);
  if (!R.rows.length) { put(doc, 'No results entered yet.', M, y + 6, { color: C.muted }); y += 20; }
  R.rows.forEach((row, i) => {
    const hs = COLS.filter((c) => c.key !== 'outcome').map((c) => measure(doc, row[c.key], { font: c.font, size: c.size || 8.5, width: c.w * FULL - 8 }));
    const rh = Math.max(11, ...hs) + 8.5;
    if (y + rh > BOTTOM - 20) { y = resultsHead(doc, page.next(), true); }
    let x = M;
    for (const c of COLS) {
      if (c.key === 'outcome') outcomeBadge(doc, row.outcome, W - M, y + (rh - 11) / 2);
      else put(doc, row[c.key], x, y + 4.6, { font: c.font, size: c.size || 8.5, color: c.color || C.ink, width: c.w * FULL - 8 });
      x += c.w * FULL;
    }
    y += rh;
    if (i < R.rows.length - 1) rule(doc, y);
  });
  rule(doc, y, M, W - M, C.ink, 1);
  const note = `${R.verdict_text}${R.t_methods ? ` Methods: ${R.t_methods}.` : ''}`;
  const nh = put(doc, note, M, y + 6, { size: 7.6, color: C.ink2, width: FULL });
  return y + nh + 12;
}

// Sample details, dates and the verification key side by side.
function band(doc, R, y, page) {
  const qs = 66, colA = FULL * 0.46, colB = FULL * 0.17, colC = FULL - colA - colB;
  const kv = (k, v, x, yy, w) => { label(doc, k, x, yy); return 9 + put(doc, v, x, yy + 8.5, { font: 'medium', size: 8.5, width: w }) + 6; };
  const half = (colA - 16) / 2;
  const h1 = Math.max(measure(doc, R.client, { font: 'medium', width: half - 6 }), measure(doc, R.batch, { font: 'medium', width: half - 6 })) + 15;
  const h2 = measure(doc, R.sample, { font: 'medium', width: colA - 16 }) + 15;
  const h3 = measure(doc, R.manufacturer, { font: 'medium', width: colA - 16 }) + 15;
  const bandH = Math.max(h1 + h2 + h3, qs + 8, 86) + 20;
  if (y + bandH > BOTTOM) y = page.next();
  rule(doc, y);
  const top = y + 11;
  label(doc, 'Sample', M, top);
  let ay = top + 13;
  kv('Client', R.client, M, ay, half - 6); kv('Batch / lot', R.batch, M + half, ay, half - 6); ay += h1;
  ay += kv('Sample', R.sample, M, ay, colA - 16) - 0;
  kv('Manufacturer', R.manufacturer, M, ay, colA - 16);

  const bx = M + colA;
  vrule(doc, bx - 8, y, y + bandH + 13);
  label(doc, 'Dates', bx + 4, top);
  let by = top + 13;
  for (const [k, v] of [['Ordered', R.d_ordered], ['Received', R.d_received], ['Analysed', R.d_analysed]]) by += kv(k, v || 'Not recorded', bx + 4, by, colB - 10) - 1;

  const cx = bx + colB;
  vrule(doc, cx, y, y + bandH + 13);
  label(doc, 'Verification', cx + 12, top);
  const qy = top + 13;
  if (R.verifyUrl) drawQr(doc, R.verifyUrl, cx + 10, qy - 2, qs);
  else doc.rect(cx + 12, qy, qs - 4, qs - 4).dash(2, { space: 2 }).lineWidth(0.6).strokeColor(C.line).stroke().undash();
  const tx = cx + 12 + qs + 6, tw = W - M - tx;
  label(doc, 'Verification key', tx, qy + 1);
  let keySize = 10;
  const key = R.vkey || 'Assigned on publish';
  while (keySize > 6.5 && widthOf(doc, key, { font: 'mono', size: keySize }) > tw) keySize -= 0.5;
  put(doc, key, tx, qy + 10, { font: 'mono', size: keySize });
  put(doc, R.signature.text, tx, qy + 25.5, { font: 'bold', size: 7.4, color: R.signature.ok ? C.green : R.signature.kind === 'bad' ? C.red : C.ink2, width: tw });
  put(doc, `Scan the code or enter the key at ${R.verifyHost}`, tx, qy + 37, { size: 6.8, color: C.muted, width: tw });
  y += bandH + 13;
  rule(doc, y);
  return y;
}

// Description, tests requested, comments and the sign-off, two to a row.
function texts(doc, R, y, page) {
  const cells = [['Sample description', R.description], ['Tests requested', R.requested], ['Comments', R.comments], ['Reviewed and released by', [R.analyst || 'Not stated', R.analyst_role].filter(Boolean).join(', ')]].filter((c) => c[1]);
  if (R.revision > 1 && R.change_note) cells.push([`Revision ${R.revision}`, R.change_note]);
  const cw = (FULL - 20) / 2;
  y += 11;
  for (let i = 0; i < cells.length; i += 2) {
    const pair = cells.slice(i, i + 2);
    const h = Math.max(...pair.map((c) => measure(doc, c[1], { size: 8.2, width: cw }))) + 10;
    if (y + h > BOTTOM) y = page.next() + 4;
    pair.forEach((c, j) => { const x = M + j * (cw + 20); label(doc, c[0], x, y); put(doc, c[1], x, y + 9, { size: 8.2, width: cw }); });
    y += h + 7;
  }
  return y - 2;
}

function chromatogram(doc, R, y, page) {
  if (!R.hplc) return y;
  const h = Math.max(78, Math.min(128, BOTTOM - y - 26));
  if (BOTTOM - y - 26 < 78) y = page.next();
  const { sheetTrace } = require('./chromatogram');
  const boxH = Math.max(78, Math.min(128, h));
  const t = sheetTrace(R.hplc, FULL, boxH);
  y += 6;
  label(doc, `Chromatogram · HPLC-UV ${t.wavelength} nm${t.source !== 'instrument' ? ' · drawn from the peak table' : ''}`, M, y);
  label(doc, 'Signal, % of main peak', M, y, { width: FULL, align: 'right' });
  y += 11;
  doc.save().translate(M, y);
  doc.lineWidth(0.4).strokeColor(C.line);
  for (const k of t.yTicks) doc.moveTo(t.pad.l, k.y).lineTo(t.w - t.pad.r, k.y).stroke();
  for (const k of t.yTicks) put(doc, String(k.v), 0, k.y - 2.6, { font: 'mono', size: 5.4, color: C.muted, width: t.pad.l - 5, align: 'right' });
  for (const k of t.xTicks) put(doc, `${k.t} min`, k.anchor === 'start' ? k.x : k.anchor === 'end' ? k.x - 40 : k.x - 20, t.h - 14, { font: 'mono', size: 5.4, color: C.muted, width: 40, align: k.anchor === 'start' ? 'left' : k.anchor === 'end' ? 'right' : 'center' });
  if (t.points.length) {
    doc.moveTo(t.points[0][0], t.base);
    for (const [px, py] of t.points) doc.lineTo(px, py);
    doc.lineTo(t.points[t.points.length - 1][0], t.base).closePath().fillOpacity(0.7).fill('#d9dbd4').fillOpacity(1);
    doc.lineWidth(0.9).strokeColor(C.ink).lineJoin('round');
    t.points.forEach(([px, py], i) => { if (i) doc.lineTo(px, py); else doc.moveTo(px, py); });
    doc.stroke();
  }
  if (t.main) {
    doc.moveTo(t.main.x, t.pad.t).lineTo(t.main.x, t.base).dash(2, { space: 2.5 }).lineWidth(0.5).strokeColor(C.ink).stroke().undash();
    const lw = widthOf(doc, t.main.label, { font: 'mono', size: 6.2 });
    put(doc, t.main.label, t.main.anchor === 'end' ? t.main.x - 6 - lw : t.main.x + 6, t.pad.t + 3, { font: 'mono', size: 6.2 });
  }
  doc.restore();
  return y + boxH + 4;
}

const SECTIONS = [header, notice, titleStrip, results, band, texts, chromatogram];

function footer(doc, R, pageNo, pages) {
  rule(doc, H - FOOT + 14);
  const text = `${R.brand} · ${R.company}. ${R.legal}${R.isSample ? ' Sample report: example data that shows what a report looks like, not a measurement of a real sample.' : ''}`;
  put(doc, text, M, H - FOOT + 20, { size: 6, color: C.muted, width: FULL - 70, lineGap: 0.8 });
  put(doc, `Page ${pageNo} of ${pages}`, W - M - 64, H - FOOT + 20, { size: 6, color: C.muted, width: 64, align: 'right' });
  if (pages > 1) put(doc, `${R.report_no}${R.revision > 1 ? ` · revision ${R.revision}` : ''}`, W - M - 160, H - FOOT + 29, { font: 'mono', size: 5.6, color: C.muted, width: 160, align: 'right' });
}
// A light diagonal mark on copies that are not a valid, current report.
function watermark(doc, R) {
  const text = R.state === 'draft' ? 'DRAFT · NOT SIGNED' : R.state === 'revoked' ? 'REVOKED' : R.state === 'invalid' ? 'NOT VERIFIED' : '';
  if (!text) return;
  doc.save().translate(W / 2, H / 2).rotate(-32).fillOpacity(0.07);
  put(doc, text, -280, -24, { font: 'bold', size: 46, color: R.state === 'draft' ? C.ink : C.red, width: 560, align: 'center' });
  doc.restore();
}

// report: certs.sheetView(...) of a signed revision or of a draft.
function reportPdf(report) {
  const R = report;
  const doc = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: true, bufferPages: true, info: { Title: `Test report ${R.report_no || 'draft'}`, Author: R.brand, Subject: R.title, Keywords: R.vkey || '' } });
  for (const [name, file] of Object.entries(FONTS)) doc.registerFont(name, file);
  const page = { next() { doc.addPage({ size: 'A4', margin: 0 }); doc.rect(M, 34, FULL, 3).fill(C.ink); return 50; } };
  let y = 34;
  for (const section of SECTIONS) y = section(doc, R, y, page);
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) { doc.switchToPage(range.start + i); watermark(doc, R); footer(doc, R, i + 1, range.count); }
  doc.end();
  return doc;
}

// rev: one entry of loadCertificate().revisions; cert: the certificates row; latest: number of the current revision.
function certificatePdf({ rev, cert, latest }) {
  const view = certs.sheetView(rev.data, { cert, rev, latest: latest || rev.rev });
  if (cert.status === 'revoked') { view.revoked_on = certs.sheetDate(cert.revoked_at); view.revoke_reason = String(cert.revoke_reason || '').replace(/\.\s*$/, ''); }
  return reportPdf(view);
}

module.exports = { certificatePdf, reportPdf };
