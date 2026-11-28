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
// Every colour of the PDF. One calm accent; red appears only on a failed result.
const C = {
  ink: '#0d0f0e', ink2: '#454842', muted: '#777a73', line: '#d9dcd4', soft: '#f4f5f2', white: '#ffffff',
  accent: '#3d8957', wash: '#e0f0e4', onAccent: '#eef6f0',
  red: '#a3271b', redWash: '#f6e4e1',
};
// Corner radii in points: the soft line style of the site, kept small enough to read as a document.
const RADIUS = { box: 6, chip: 2.5 };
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
  doc.path(LOGO.paths['lg-sq']).fill(C.accent);
  doc.path(LOGO.paths['lg-ck']).fill(C.white);
  doc.path(LOGO.paths['lg-wd']).fill(C.ink, 'even-odd');
  doc.restore();
  return bw * s;
}

// ---- text ---------------------------------------------------------------------------------
// The embedded faces are Latin subsets. A character the mono face lacks (≤ ≥) is set in the sans face; anything
// else the Geist faces lack is set in a fallback face: first the other Geist Mono subsets in node_modules (Latin
// Extended, Cyrillic, Vietnamese), then fonts the system has (DejaVu Sans for Greek, arrows and mathematical signs,
// Noto Sans CJK or WenQuanYi Zen Hei for Chinese, Japanese and Korean; the Docker image installs DejaVu and
// WenQuanYi; bold text takes DejaVu Sans Bold). A Greek word is set in one face throughout. Only a character that
// no face has is replaced: Greek letters, arrows and a few signs are written out (SPELL: "alpha", "->"), anything
// else is written as its code point ("[U+6F22]") and the footer says so. The PDF never shows a box or a "?".
// A thin or narrow space and a non-breaking hyphen are always set as the space and hyphen of the face.
const PLAIN = { '\u2009': ' ', '\u202f': '\u00a0', '\u2010': '-', '\u2011': '-' };
const GREEK = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma sigma tau upsilon phi chi psi omega'.split(' ');
const SPELL = {
  // α to ω (with the final ς) and Α to Ω; a letter with an accent is spelt as its base letter (see spell)
  ...Object.fromEntries(GREEK.map((name, i) => [String.fromCodePoint(0x3b1 + i), name])),
  ...Object.fromEntries(GREEK.filter((_, i) => i !== 17).map((name, i) => [String.fromCodePoint(0x391 + i + (i > 16 ? 1 : 0)), name[0].toUpperCase() + name.slice(1)])),
  'Δ': 'delta ', 'μ': 'µ', 'ϑ': 'theta', 'ϕ': 'phi', 'ϵ': 'epsilon',
  '→': '->', '←': '<-', '↔': '<->', '⇒': '=>', '⇐': '<=', '⇔': '<=>', '⁺': '+', '⁻': '-', '✓': 'yes', '✗': 'no', '℃': '°C',
};
const spell = (ch) => SPELL[ch] ?? SPELL[ch.normalize('NFD').charAt(0)];
const FALLBACKS = [
  ...['latin-ext', 'cyrillic', 'cyrillic-ext', 'vietnamese'].map((subset) => ({ file: path.join(FONT_DIR, `geist-mono/files/geist-mono-${subset}-500-normal.woff`) })),
  { file: '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', boldFile: '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf' },
  { file: '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', family: 'NotoSansCJKsc-Regular' },
  { file: '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc', family: 'WenQuanYiZenHei' },
  { file: '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc', family: 'WenQuanYiMicroHei' },
].filter((f) => fs.existsSync(f.file)).map((f, i) => ({ ...f, name: `fallback${i}`, bold: f.boldFile && fs.existsSync(f.boldFile) ? `fallback${i}b` : '' }));
// Every fallback face by name, with its bold twin where the system has one (for the bold title and labels).
const FALLBACK_FILES = new Map(FALLBACKS.flatMap((f) => [[f.name, { file: f.file, family: f.family }]].concat(f.bold ? [[f.bold, { file: f.boldFile }]] : [])));
// Which characters a face has, read with pdfkit's own font reader; each file is opened once, when first needed.
const FACES = new Map();
function face(name) {
  if (!FACES.has(name)) {
    const fb = FALLBACK_FILES.get(name);
    let f = null;
    try { f = require('fontkit').openSync(fb ? fb.file : FONTS[name], fb && fb.family); } catch { /* treated as a face without glyphs */ }
    FACES.set(name, f && f.hasGlyphForCodePoint ? f : null);
  }
  return FACES.get(name);
}
const hasGlyph = (name, ch) => { const f = face(name); return !!f && f.hasGlyphForCodePoint(ch.codePointAt(0)); };
// The face that sets a character in text of the given face, or '' when none can.
function faceFor(font, ch) {
  if (ch === '\n' || hasGlyph(font, ch)) return font;
  const alt = font === 'mono' ? 'medium' : 'mono';
  if (hasGlyph(alt, ch)) return alt;
  const fb = FALLBACKS.find((f) => hasGlyph(f.name, ch));
  return fb ? boldOf(font, fb, ch) : '';
}
// Bold text takes the bold twin of a fallback face when there is one that has the character.
const boldOf = (font, fb, ...chars) => (font === 'bold' && fb.bold && chars.every((ch) => hasGlyph(fb.bold, ch)) ? fb.bold : fb.name);
// A Greek word is one unit: set in one face that has all of its letters (Geist has a few, such as λ and Ω, DejaVu
// has them all), and written out letter by letter only when no face has every one of them, never half and half.
const GREEK_WORD = /[\u0370-\u03ff\u1f00-\u1fff]+/gu;
const isGreekWord = (part) => /^[\u0370-\u03ff\u1f00-\u1fff]+$/u.test(part);
function wordFace(font, word) {
  const chars = Array.from(word);
  const own = [font, font === 'mono' ? 'medium' : 'mono'].find((name) => chars.every((ch) => hasGlyph(name, ch)));
  if (own) return own;
  const fb = FALLBACKS.find((f) => chars.every((ch) => hasGlyph(f.name, ch)));
  return fb ? boldOf(font, fb, ...chars) : '';
}
function clean(doc, value) {
  const s = Array.from(String(value ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, ''), (c) => PLAIN[c] ?? c).join('')
    .replace(GREEK_WORD, (word) => (wordFace('sans', word) ? word : Array.from(word, (ch) => spell(ch) ?? ch).join('')));
  return Array.from(s, (ch) => {
    if (faceFor('sans', ch)) return ch;                             // a face has it: set as typed
    const spelt = spell(ch);
    if (spelt !== undefined) return spelt;
    doc._codePoints = true;                                       // the footer explains the codes
    return `[U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}]`;
  }).join('');
}
// Splits cleaned text into runs of one face each.
function runsOf(s, font) {
  const runs = [];
  const add = (f, text) => { const last = runs[runs.length - 1]; if (last && last.face === f) last.text += text; else runs.push({ face: f, text }); };
  for (const part of s.split(/([\u0370-\u03ff\u1f00-\u1fff]+)/u)) {
    const whole = part && isGreekWord(part) ? wordFace(font, part) : '';
    if (whole) add(whole, part);
    else for (const ch of part) add(faceFor(font, ch) || font, ch);
  }
  return runs;
}
// For measuring line breaks in one face: a character set in another face counts as a character of about its
// width (a wide CJK character as "M " so that a line may still break after it).
const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}]/u;
const shapeOf = (s, font) => runsOf(s, font).map((r) => (r.face === font ? r.text : Array.from(r.text).map((ch) => (WIDE.test(ch) ? 'M ' : font === 'mono' ? 'x' : 'n')).join(''))).join('');
// Sets one run of text and returns its height.
function put(doc, value, x, y, { font = 'sans', size = 8.5, color = C.ink, width, align = 'left', spacing = 0, upper = false, lineGap = 1.2 } = {}) {
  let s = clean(doc, value);
  if (upper) s = s.toUpperCase();
  const opts = { width, align, characterSpacing: spacing, lineGap, lineBreak: width !== undefined };
  const runs = runsOf(s, font);
  if (runs.length > 1 || (runs.length === 1 && runs[0].face !== font)) {
    doc.fontSize(size).fillColor(color);
    runs.forEach((r, i) => { doc.font(r.face); if (i === 0) doc.text(r.text, x, y, { ...opts, continued: runs.length > 1 }); else doc.text(r.text, { ...opts, continued: i < runs.length - 1 }); });
    return width !== undefined ? measure(doc, s, { font, size, width, spacing, lineGap }) : size * 1.2;
  }
  doc.font(font).fontSize(size).fillColor(color);
  doc.text(s, x, y, opts);
  return width !== undefined ? doc.heightOfString(s, opts) : size * 1.2;
}
function measure(doc, value, { font = 'sans', size = 8.5, width, spacing = 0, lineGap = 1.2 } = {}) {
  const s = shapeOf(clean(doc, value), font);
  doc.font(font).fontSize(size);
  return doc.heightOfString(s, { width, characterSpacing: spacing, lineGap });
}
// The width of one line, each run measured in the face that sets it.
function widthOf(doc, value, { font = 'sans', size = 8.5, spacing = 0, upper = false } = {}) {
  let s = clean(doc, value);
  if (upper) s = s.toUpperCase();
  doc.fontSize(size);
  return runsOf(s, font).reduce((w, r) => w + doc.font(r.face).widthOfString(r.text, { characterSpacing: spacing }), 0);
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
// Outcome marks: a pass is the light wash with accent text and a faint accent border, a fail is solid red,
// "reported only" is grey.
function outcomeBadge(doc, outcome, xRight, y) {
  if (!outcome) return;                                 // a draft row without a result has no outcome yet
  const w = 33, h = 11.5, x = xRight - w;
  if (outcome === 'FAIL') doc.roundedRect(x, y, w, h, RADIUS.chip).fill(C.red);
  else if (outcome === 'PASS') {
    doc.roundedRect(x, y, w, h, RADIUS.chip).fill(C.wash);
    doc.roundedRect(x + 0.3, y + 0.3, w - 0.6, h - 0.6, RADIUS.chip).lineWidth(0.6).strokeOpacity(0.3).strokeColor(C.accent).stroke().strokeOpacity(1);
  } else doc.roundedRect(x + 0.3, y + 0.3, w - 0.6, h - 0.6, RADIUS.chip).lineWidth(0.6).strokeColor(C.line).stroke();
  put(doc, outcome, x, y + 3, { font: 'bold', size: 6, color: outcome === 'FAIL' ? C.white : outcome === 'PASS' ? C.accent : C.ink2, width: w, align: 'center', spacing: 0.55 });
}

// ---- sections ---------------------------------------------------------------------------------
// Each takes (doc, report, y, ctx) and returns the new y. ctx.d is the density (spacing and chart height),
// ctx.next() starts a new page. To change the order of the page, change SECTIONS.
const DENSITIES = [
  { row: 12.5, gap: 13, chart: 112, text: 8.4 },      // up to about eight rows: generous
  { row: 9.5, gap: 11, chart: 96, text: 8.2 },
  { row: 7.5, gap: 9, chart: 80, text: 8 },
  { row: 6, gap: 7, chart: 64, text: 7.8 },           // about fourteen rows with a chromatogram
];

function header(doc, R, y) {
  doc.rect(M, y, FULL, 2).fill(C.ink);
  y += 15;
  drawLogo(doc, M, y, 19, R.brand);
  label(doc, 'Test report', W - M - 240, y - 1, { width: 240, align: 'right' });
  const no = R.report_no || 'Assigned on publish';
  const noW = widthOf(doc, no, { font: 'mono', size: 10 });
  put(doc, no, W - M - noW, y + 9, { font: 'mono', size: 10 });
  let tx = W - M - noW - 7;
  for (const t of R.tags.slice().reverse()) {
    const tw = widthOf(doc, t.text, { font: 'mono', size: 5.6, spacing: 0.5, upper: true }) + 10;
    tx -= tw;
    if (t.kind === 'bad') doc.roundedRect(tx, y + 8.8, tw, 10.6, RADIUS.chip).fill(C.red);
    else doc.roundedRect(tx, y + 8.8, tw, 10.6, RADIUS.chip).lineWidth(0.6).strokeColor(C.ink).stroke();
    put(doc, t.text, tx + 5, y + 11.7, { font: 'mono', size: 5.6, color: t.kind === 'bad' ? C.white : C.ink, spacing: 0.5, upper: true });
    tx -= 5;
  }
  y += 32;
  rule(doc, y);
  return y;
}

// Shown only when this copy must not be read as a current, valid report. The wording is certs.sheetView's,
// which the printed web page uses too.
function notice(doc, R, y) {
  const text = R.notice;
  if (!text) return y;
  const bad = R.state === 'revoked' || R.state === 'invalid';
  const h = measure(doc, text, { font: 'medium', size: 8, width: FULL - 20 }) + 11;
  doc.roundedRect(M, y + 8, FULL, h, RADIUS.box).lineWidth(0.6).fillAndStroke(bad ? C.redWash : C.soft, bad ? C.red : C.ink);
  put(doc, text, M + 10, y + 13.5, { font: 'medium', size: 8, color: bad ? C.red : C.ink, width: FULL - 20 });
  return y + h + 8;
}

// The title breaks only between words and never inside its brackets: "Tirzepatide (100 mg/mL)" moves "(100 mg/mL)"
// to the next line as a whole instead of leaving "(100 mg/" behind. Each line is set by hand and fits the width; a
// single word or bracket wider than the line still wraps inside the room it has.
function titleLines(doc, title, size, width) {
  const lines = [];
  for (const unit of String(title || '').match(/\([^()]*\)\S*|\S+/g) || []) {
    const joined = lines.length ? `${lines[lines.length - 1]} ${unit}` : '';
    if (joined && widthOf(doc, joined, { font: 'bold', size }) <= width) lines[lines.length - 1] = joined;
    else lines.push(unit);
  }
  return lines.join('\n');
}

function titleStrip(doc, R, y, ctx) {
  // result strip, right
  const cells = [{ label: 'Result', value: R.verdict_title, box: true }];
  if (R.show_identity) cells.push({ label: 'Identified', value: R.t_identity });
  if (R.t_purity) cells.push({ label: 'Purity', value: R.t_purity });
  if (R.t_content) cells.push({ label: 'Content', value: R.t_content });
  // A long value is set smaller, then cut, inside the room its tile has: every tile the web page shows is
  // printed, and the strip never takes more than 70 % of the line, so the title keeps the rest.
  const padX = 13, stripH = 42, CELL_MAX = 150, BOX_W = 76;
  const room = Math.min(CELL_MAX, (FULL * 0.7 - BOX_W) / Math.max(1, cells.length - 1));
  for (const c of cells) {
    c.size = c.box ? 15 : 13;
    const fits = () => widthOf(doc, c.value, { font: 'bold', size: c.size }) + padX * 2 <= room;
    while (!c.box && c.size > 10 && !fits()) c.size -= 0.5;
    while (!c.box && !fits() && c.value.length > 2) c.value = `${c.value.slice(0, -2).trimEnd()}…`;
    c.w = Math.max(c.box ? BOX_W : 60, widthOf(doc, c.value, { font: 'bold', size: c.size }) + padX * 2);
  }
  const stripW = cells.reduce((sum, c) => sum + c.w, 0);
  const sx = W - M - stripW, sy = y + ctx.d.gap + 2;
  let cx = sx;
  for (const c of cells) {
    // a copy that is revoked or did not verify never shows a coloured verdict; the fill follows the rounded strip
    // a draft without any result yet shows no verdict: the box stays grey and says "Pending"
    const pending = c.box && R.overall === 'PENDING';
    if (c.box) doc.save().roundedRect(sx, sy, stripW, stripH, RADIUS.box).clip().rect(cx, sy, c.w, stripH).fill(pending ? C.soft : R.state === 'invalid' || R.state === 'revoked' ? C.ink2 : R.overall === 'FAIL' ? C.red : C.accent).restore();
    label(doc, c.label, cx + padX, sy + 9, { color: pending ? C.muted : c.box ? C.onAccent : C.muted });
    put(doc, c.value, cx + padX, sy + 19 + (c.box ? 0 : (13 - c.size) * 0.7), { font: 'bold', size: c.size, color: pending ? C.ink2 : c.box ? C.white : C.ink });
    if (!c.box && cx > sx + cells[0].w + 0.5) vrule(doc, cx, sy, sy + stripH);
    cx += c.w;
  }
  doc.roundedRect(sx, sy, stripW, stripH, RADIUS.box).lineWidth(0.6).strokeColor(C.line).stroke();

  // title and numbers, left
  const tw = FULL - stripW - 18;
  let size = 20;
  while (size > 12 && measure(doc, titleLines(doc, R.title, size, tw), { font: 'bold', size, width: tw, lineGap: 0 }) > size * 2.6) size -= 1;
  const th = put(doc, titleLines(doc, R.title, size, tw), M, sy + 1, { font: 'bold', size, width: tw, lineGap: 0 });
  let ix = M;
  let iy = sy + 1 + th + 3, bottom = iy;
  const LINE = 11, lineGap = LINE - doc.font('mono').fontSize(7.6).currentLineHeight();
  for (const [k, v] of [['Sample no.', R.sample_no], ['Order', R.order_no], ['Task', R.task_no], ['Issued', R.d_issued]].filter((pair) => pair[1])) {
    const kw = widthOf(doc, k, { size: 8 }) + 3.5, vw = widthOf(doc, v, { font: 'mono', size: 7.6 });
    // a pair that would run under the strip starts a new line; a value too long for a line of its own wraps
    // within the room left of the strip
    if (ix > M && ix + kw + vw > M + tw) { ix = M; iy += LINE; }
    put(doc, k, ix, iy, { size: 8, color: C.ink2 });
    if (ix + kw + vw > M + tw) {
      iy += put(doc, v, ix + kw, iy + 0.5, { font: 'mono', size: 7.6, width: M + tw - ix - kw, lineGap });
      bottom = iy; ix = M;
      continue;
    }
    put(doc, v, ix + kw, iy + 0.5, { font: 'mono', size: 7.6 });
    ix += kw + vw + 13;
    bottom = iy + LINE;
  }
  y = Math.max(bottom, sy + stripH) + ctx.d.gap + 1;
  rule(doc, y);
  return y;
}

const COLS = [{ key: 'test', title: 'Test', w: 0.24, font: 'bold' }, { key: 'method', title: 'Method', w: 0.19, color: C.ink2 }, { key: 'result', title: 'Result', w: 0.27, font: 'mono', size: 8 }, { key: 'specification', title: 'Specification', w: 0.2, font: 'mono', size: 7.6, color: C.ink2 }, { key: 'outcome', title: 'Outcome', w: 0.1 }];
function resultsHead(doc, y, continued) {
  label(doc, continued ? 'Results, continued' : 'Results', M, y);
  y += 15;
  let x = M;
  for (const c of COLS) { label(doc, c.title, x, y, { width: c.w * FULL - (c.key === 'outcome' ? 0 : 8), align: c.key === 'outcome' ? 'right' : 'left', size: 5.8 }); x += c.w * FULL; }
  y += 11;
  rule(doc, y, M, W - M, C.ink, 0.8);
  return y;
}
function results(doc, R, y, ctx) {
  y = resultsHead(doc, y + ctx.d.gap, false);
  if (!R.rows.length) { put(doc, 'No results entered yet.', M, y + 6, { color: C.muted }); y += 20; }
  R.rows.forEach((row, i) => {
    const hs = COLS.filter((c) => c.key !== 'outcome').map((c) => measure(doc, row[c.key], { font: c.font, size: c.size || 8.5, width: c.w * FULL - 8 }));
    const rh = Math.max(10.5, ...hs) + ctx.d.row;
    if (y + rh > BOTTOM - 22) y = resultsHead(doc, ctx.next(), true);
    let x = M;
    for (const c of COLS) {
      if (c.key === 'outcome') outcomeBadge(doc, row.outcome, W - M, y + (rh - 11.5) / 2);
      else put(doc, row[c.key], x, y + ctx.d.row / 2 + (8.5 - (c.size || 8.5)) * 0.6, { font: c.font, size: c.size || 8.5, color: c.color || C.ink, width: c.w * FULL - 8 });
      x += c.w * FULL;
    }
    y += rh;
    if (i < R.rows.length - 1) rule(doc, y);
  });
  rule(doc, y, M, W - M, C.ink, 0.8);
  const note = `${R.verdict_text}${R.t_methods ? ` Methods: ${R.t_methods}.` : ''}`;
  const nh = put(doc, note, M, y + 6, { size: 7.6, color: C.ink2, width: FULL });
  return y + nh + ctx.d.gap;
}

// Three columns: who and what | when | how to verify.
function band(doc, R, y, ctx) {
  const qs = 68, gapX = 14;
  const colA = FULL * 0.375, colB = FULL * 0.2, colC = FULL - colA - colB;
  const half = (colA - gapX) / 2;
  const cell = (k, v, x, yy, w) => { label(doc, k, x, yy); return 9.5 + put(doc, v, x, yy + 9, { font: 'medium', size: 8.4, width: w }) + 5; };
  const cellH = (v, w) => 9.5 + measure(doc, v, { font: 'medium', size: 8.4, width: w }) + 5;
  const h1 = Math.max(cellH(R.client, half), cellH(R.batch, half));
  const hA = h1 + cellH(R.sample, colA - gapX) + cellH(R.manufacturer, colA - gapX);
  const bandH = Math.max(hA, qs + 2, 3 * 24.5) + ctx.d.gap * 2 - 4;
  if (y + bandH > BOTTOM) y = ctx.next();
  rule(doc, y);
  const top = y + ctx.d.gap;
  cell('Client', R.client, M, top, half);
  cell('Batch / lot', R.batch, M + half + gapX, top, half - gapX);
  let ay = top + h1;
  ay += cell('Sample', R.sample, M, ay, colA - gapX);
  cell('Manufacturer', R.manufacturer, M, ay, colA - gapX);

  const bx = M + colA + 6;
  let by = top;
  for (const [k, v] of [['Ordered', R.d_ordered], ['Received', R.d_received], ['Analysed', R.d_analysed]]) by += cell(k, v || 'Not recorded', bx, by, colB - 12);

  const cx = M + colA + colB;
  if (R.verifyUrl) drawQr(doc, R.verifyUrl, cx, top - 3, qs);
  else doc.rect(cx + 3, top, qs - 6, qs - 6).dash(2, { space: 2 }).lineWidth(0.6).strokeColor(C.line).stroke().undash();
  const tx = cx + qs + 8, tw = W - M - tx;
  label(doc, 'Report ID', tx, top);
  let keySize = 10.5;
  const key = R.vkey || 'Assigned on publish';
  while (keySize > 6.5 && widthOf(doc, key, { font: 'mono', size: keySize }) > tw) keySize -= 0.5;
  put(doc, key, tx, top + 10, { font: 'mono', size: keySize });
  put(doc, R.signature.text, tx, top + 27, { font: 'bold', size: 7.4, color: R.signature.ok ? C.accent : R.signature.kind === 'bad' ? C.red : C.ink2, width: tw });
  put(doc, `Check it at ${R.verifyHost}`, tx, top + 38.5, { size: 6.9, color: C.muted, width: tw });
  y += bandH;
  rule(doc, y);
  return y;
}

// Description, tests requested, comments and the sign-off, two to a row.
function texts(doc, R, y, ctx) {
  const cells = [['Sample description', R.description], ['Tests requested', R.requested], ['Comments', R.comments], ['Reviewed and released by', [R.analyst || 'Not stated', R.analyst_role].filter(Boolean).join(', ')]].filter((c) => c[1]);
  if (R.revision > 1 && R.change_note) cells.push([`Revision ${R.revision}`, R.change_note]);
  const cw = (FULL - 22) / 2, size = ctx.d.text;
  y += ctx.d.gap;
  for (let i = 0; i < cells.length; i += 2) {
    const pair = cells.slice(i, i + 2);
    const h = Math.max(...pair.map((c) => measure(doc, c[1], { size, width: cw }))) + 10;
    if (y + h > BOTTOM) y = ctx.next() + 4;
    pair.forEach((c, j) => { const x = M + j * (cw + 22); label(doc, c[0], x, y); put(doc, c[1], x, y + 9.5, { size, width: cw }); });
    y += h + ctx.d.gap - 3;
  }
  return y;
}

function chromatogram(doc, R, y, ctx) {
  if (!R.hplc) return y;
  const boxH = ctx.d.chart + 22;
  if (y + boxH + 4 > BOTTOM) y = ctx.next();
  const { sheetTrace } = require('./chromatogram');
  const t = sheetTrace(R.hplc, FULL - 20, ctx.d.chart);
  y += 2;
  doc.roundedRect(M, y, FULL, boxH, RADIUS.box).lineWidth(0.6).strokeColor(C.line).stroke();
  label(doc, `Chromatogram · HPLC-UV ${t.wavelength} nm${t.source !== 'instrument' ? ' · drawn from the peak table' : ''}`, M + 10, y + 8);
  label(doc, 'Signal, % of main peak', M + 10, y + 8, { width: FULL - 20, align: 'right' });
  doc.save().translate(M + 10, y + 19);
  doc.lineWidth(0.4).strokeColor(C.line);
  for (const k of t.yTicks) doc.moveTo(t.pad.l, k.y).lineTo(t.w - t.pad.r, k.y).stroke();
  for (const k of t.yTicks) put(doc, String(k.v), 0, k.y - 2.6, { font: 'mono', size: 5.2, color: C.muted, width: t.pad.l - 5, align: 'right' });
  for (const k of t.xTicks) put(doc, `${k.t} min`, k.anchor === 'start' ? k.x : k.anchor === 'end' ? k.x - 40 : k.x - 20, t.h - 13, { font: 'mono', size: 5.2, color: C.muted, width: 40, align: k.anchor === 'start' ? 'left' : k.anchor === 'end' ? 'right' : 'center' });
  if (t.points.length) {
    doc.moveTo(t.points[0][0], t.base);
    for (const [px, py] of t.points) doc.lineTo(px, py);
    doc.lineTo(t.points[t.points.length - 1][0], t.base).closePath().fillOpacity(0.75).fill(C.line).fillOpacity(1);
    doc.lineWidth(0.8).strokeColor(C.ink).lineJoin('round');
    t.points.forEach(([px, py], i) => { if (i) doc.lineTo(px, py); else doc.moveTo(px, py); });
    doc.stroke();
  }
  if (t.main) {
    doc.moveTo(t.main.x, t.pad.t).lineTo(t.main.x, t.base).dash(2, { space: 2.5 }).lineWidth(0.5).strokeColor(C.ink).stroke().undash();
    const lw = widthOf(doc, t.main.label, { font: 'mono', size: 6 });
    put(doc, t.main.label, t.main.x + 6 + lw > t.w - t.pad.r ? t.main.x - 6 - lw : t.main.x + 6, t.pad.t + 2, { font: 'mono', size: 6 });
  }
  doc.restore();
  return y + boxH + 4;
}

const SECTIONS = [header, notice, titleStrip, results, band, texts, chromatogram];

function footer(doc, R, pageNo, pages) {
  rule(doc, H - FOOT + 14);
  const text = `${R.brand} · ${R.company}. ${R.legal}${R.isSample ? ' Sample report: example data that shows what a report looks like, not a measurement of a real sample.' : ''}${doc._codePoints ? ' Characters the fonts of this PDF cannot show are written as their Unicode code (U+…); the report page shows them as entered.' : ''}`;
  put(doc, text, M, H - FOOT + 20, { size: 6, color: C.muted, width: FULL - 70, lineGap: 0.8 });
  put(doc, `Page ${pageNo} of ${pages}`, W - M - 64, H - FOOT + 20, { size: 6, color: C.muted, width: 64, align: 'right' });
  if (pages > 1) put(doc, `${R.report_no}${R.revision > 1 ? ` · revision ${R.revision}` : ''}`, W - M - 160, H - FOOT + 29, { font: 'mono', size: 5.6, color: C.muted, width: 160, align: 'right' });
}
// A light diagonal mark on copies that are not a valid, current report.
function watermark(doc, R) {
  const text = R.state === 'draft' ? 'DRAFT · NOT SIGNED' : R.state === 'revoked' ? 'REVOKED' : R.state === 'invalid' ? 'NOT VERIFIED' : '';
  if (!text) return;
  doc.save().translate(W / 2, H / 2).rotate(-32).fillOpacity(0.06);
  put(doc, text, -280, -24, { font: 'bold', size: 46, color: R.state === 'draft' ? C.ink : C.red, width: 560, align: 'center' });
  doc.restore();
}

// Draws every section at one density. Returns the document and how many pages it took.
function compose(R, density) {
  const doc = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: true, bufferPages: true, info: { Title: `Test report ${R.report_no || 'draft'}`, Author: R.brand, Subject: R.title, Keywords: R.vkey || '' } });
  for (const [name, file] of Object.entries(FONTS)) doc.registerFont(name, file);
  for (const [name, f] of FALLBACK_FILES) doc.registerFont(name, f.file, f.family);
  const ctx = { d: density, next() { doc.addPage({ size: 'A4', margin: 0 }); doc.rect(M, 34, FULL, 2).fill(C.ink); return 48; } };
  let y = 34;
  for (const section of SECTIONS) y = section(doc, R, y, ctx);
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) { doc.switchToPage(range.start + i); watermark(doc, R); footer(doc, R, i + 1, range.count); }
  return { doc, pages: range.count };
}

// report: certs.sheetView(...) of a signed revision or of a draft. The roomiest spacing that keeps the
// report on one page is used; a report too long for one page flows on at the normal spacing.
function reportPdf(report) {
  let chosen = null;
  for (const density of DENSITIES) {
    const attempt = compose(report, density);
    if (attempt.pages === 1) { chosen = attempt; break; }
    attempt.doc.on('data', () => {}); attempt.doc.end();           // discard this try
  }
  if (!chosen) chosen = compose(report, DENSITIES[1]);
  chosen.doc.end();
  return chosen.doc;
}

// rev: one entry of loadCertificate().revisions; cert: the certificates row; latest: number of the current revision.
function certificatePdf({ rev, cert, latest }) {
  return reportPdf(certs.sheetView(rev.data, { cert, rev, latest: latest || rev.rev }));
}

module.exports = { certificatePdf, reportPdf };
