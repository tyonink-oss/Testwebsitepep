#!/usr/bin/env node
'use strict';
// Generates the product placeholders as technical drawings:
//   public/img/products/<slug>.svg     main view
//   public/img/products/<slug>-2.svg   specification plate
// Text is converted to outlines with the brand fonts, so the files render identically everywhere.
// To replace a placeholder with a photo, drop <slug>.jpg (or .webp/.png) next to it: photos win.
const fs = require('fs');
const path = require('path');
const fontkit = require('fontkit');
const catalog = require('../src/catalog');
const { slugify } = require('../src/util');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'public', 'img', 'products');
const F = (p) => fontkit.openSync(path.join(ROOT, 'node_modules', '@fontsource', p));
const fonts = {
  display: F('archivo/files/archivo-latin-700-normal.woff'),
  mono: F('geist-mono/files/geist-mono-latin-400-normal.woff'),
  dot: F('doto/files/doto-latin-900-normal.woff'),
};
const BG = '#090d0c', GRID = '#131b19', GRID2 = '#1b2523', LINE = '#edf2ef', MUTED = '#6f807a', DIM = '#40524e', SIG = '#ff5a1f';
const brand = (process.env.BRAND_NAME || 'Lyovane').toUpperCase();

const ascii = (s) => String(s).replace(/β/g, 'B').replace(/α/g, 'A').replace(/γ/g, 'G').replace(/[−–]/g, '-').replace(/·/g, '-').replace(/×/g, 'x').replace(/Ø/g, 'D').replace(/[^\x20-\x7e]/g, '');
const round = (d) => d.replace(/-?\d+\.\d+/g, (m) => String(Math.round(Number(m) * 10) / 10));
function measure(str, font, size, spacing = 0) {
  const run = fonts[font].layout(ascii(str));
  const scale = size / fonts[font].unitsPerEm;
  return run.positions.reduce((w, p) => w + p.xAdvance * scale + spacing, 0) - spacing;
}
// Text as an outlined SVG path. anchor: start | middle | end.
function T(str, font, size, x, y, anchor = 'start', fill = LINE, spacing = 0) {
  const run = fonts[font].layout(ascii(str));
  const scale = size / fonts[font].unitsPerEm;
  const width = measure(str, font, size, spacing);
  let cx = anchor === 'middle' ? x - width / 2 : anchor === 'end' ? x - width : x;
  let d = '';
  run.glyphs.forEach((g, i) => { d += g.path.scale(scale, -scale).translate(cx, y).toSVG(); cx += run.positions[i].xAdvance * scale + spacing; });
  return `<path d="${round(d)}" fill="${fill}"/>`;
}
function fit(str, font, size, maxW, x, y, anchor, fill, spacing = 0) {
  let s = size;
  while (s > 12 && measure(str, font, s, spacing) > maxW) s -= 2;
  return T(str, font, s, x, y, anchor, fill, spacing);
}

// ---- drawing sheet -------------------------------------------------------------------------
function sheet(p, inner) {
  let g = '';
  for (let i = 60; i < 1200; i += 60) g += `<path d="M${i} 0V1200M0 ${i}H1200" stroke="${i % 300 === 0 ? GRID2 : GRID}" stroke-width="1"/>`;
  const reg = (x, y) => `<path d="M${x - 16} ${y}H${x + 16}M${x} ${y - 16}V${y + 16}" stroke="${DIM}" stroke-width="1.5"/><circle cx="${x}" cy="${y}" r="7" fill="none" stroke="${DIM}" stroke-width="1.5"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 1200" width="1200" height="1200">
<rect width="1200" height="1200" fill="${BG}"/>${g}
<rect x="42" y="42" width="1116" height="1116" fill="none" stroke="${GRID2}" stroke-width="2"/>
${reg(42, 42)}${reg(1158, 42)}${reg(42, 1158)}${reg(1158, 1158)}
${T(brand, 'mono', 19, 78, 96, 'start', MUTED, 5)}${T(`DWG ${p.code}`, 'mono', 19, 1122, 96, 'end', MUTED, 4)}
<rect x="78" y="112" width="10" height="10" fill="${SIG}"/>${T('RESEARCH USE ONLY', 'mono', 13, 100, 122, 'start', DIM, 3)}
${inner}
<path d="M78 1012H1122" stroke="${GRID2}" stroke-width="2"/><path d="M78 1012H240" stroke="${SIG}" stroke-width="2"/>
${fit(p.name.toUpperCase(), 'display', 56, 700, 78, 1088, 'start', LINE, -1)}
${T(p.amount, 'dot', 60, 1122, 1090, 'end', SIG, 1)}
${T(p.kindLabel, 'mono', 14, 78, 1126, 'start', MUTED, 3)}${T('SCALE 2:1', 'mono', 14, 1122, 1126, 'end', DIM, 3)}
</svg>`;
}
const dimV = (x, y1, y2, label) => `<path d="M${x} ${y1}V${y2}M${x - 9} ${y1}H${x + 9}M${x - 9} ${y2}H${x + 9}" stroke="${MUTED}" stroke-width="1.5" fill="none"/><path d="M${x} ${y1}l-5 12h10zM${x} ${y2}l-5 -12h10z" fill="${MUTED}"/><g transform="translate(${x - 14} ${(y1 + y2) / 2}) rotate(-90)">${T(label, 'mono', 15, 0, 0, 'middle', MUTED, 2)}</g>`;
const dimH = (x1, x2, y, label) => `<path d="M${x1} ${y}H${x2}M${x1} ${y - 9}V${y + 9}M${x2} ${y - 9}V${y + 9}" stroke="${MUTED}" stroke-width="1.5" fill="none"/><path d="M${x1} ${y}l12 -5v10zM${x2} ${y}l-12 -5v10z" fill="${MUTED}"/>${T(label, 'mono', 15, (x1 + x2) / 2, y + 28, 'middle', MUTED, 2)}`;
// Leader line from a point to a label on the right or left.
function callout(x, y, lx, ly, label, sub) {
  const right = lx > x;
  return `<circle cx="${x}" cy="${y}" r="5" fill="${SIG}"/><path d="M${x} ${y}L${lx - (right ? 30 : -30)} ${ly}H${lx}" stroke="${SIG}" stroke-width="1.5" fill="none"/>` +
    T(label, 'mono', 15, lx + (right ? 12 : -12), ly + 5, right ? 'start' : 'end', LINE, 2) + (sub ? T(sub, 'mono', 12, lx + (right ? 12 : -12), ly + 25, right ? 'start' : 'end', MUTED, 2) : '');
}

// A crimped serum vial drawn as an outline. Returns { svg, top, capTop }.
function vial(cx, baseY, w, h, { cake = true, liquid = 0, tint, label, sw = 3 } = {}) {
  const x = cx - w / 2, top = baseY - h, neckW = w * 0.46, capW = w * 0.62, r = w * 0.12;
  const sh = w * 0.17, neckH = w * 0.1, crimpH = w * 0.2, capH = w * 0.12;
  const yNeck = top - sh, yCrimp = yNeck - neckH, yCap = yCrimp - crimpH, capTop = yCap - capH;
  let s = '';
  const body = `M${x} ${top + r}Q${x} ${top} ${cx - neckW / 2} ${yNeck}V${yCrimp}H${cx + neckW / 2}V${yNeck}Q${x + w} ${top} ${x + w} ${top + r}V${baseY - r}Q${x + w} ${baseY} ${x + w - r} ${baseY}H${x + r}Q${x} ${baseY} ${x} ${baseY - r}Z`;
  s += `<path d="${body}" fill="${LINE}" fill-opacity=".035"/>`;
  if (liquid) {
    const ly = baseY - h * liquid;
    for (let yy = ly + 16; yy < baseY - 10; yy += 16) s += `<path d="M${x + 12} ${yy}H${x + w - 12}" stroke="${LINE}" stroke-opacity=".13" stroke-width="1"/>`;
    s += `<path d="M${x + sw} ${ly}Q${cx} ${ly + 9} ${x + w - sw} ${ly}" fill="none" stroke="${SIG}" stroke-width="2"/>`;
  }
  if (cake) {
    const ch = h * 0.17, cy = baseY - ch, col = tint === 'blue' ? '#7fb6d9' : LINE;
    s += `<path d="M${x + sw + 3} ${cy + 6}Q${cx - w * 0.2} ${cy - 9} ${cx} ${cy + 2}T${x + w - sw - 3} ${cy + 5}" fill="none" stroke="${col}" stroke-width="1.5" stroke-dasharray="5 5"/>`;
    for (let i = 0; i < 70; i++) {
      const px = x + sw + 12 + ((i * 53) % Math.max(10, w - 2 * sw - 24)), py = cy + 12 + ((i * 29) % Math.max(10, ch - 22));
      s += `<rect x="${px.toFixed(0)}" y="${py.toFixed(0)}" width="3" height="3" fill="${col}" opacity="${0.35 + ((i * 7) % 5) / 10}"/>`;
    }
  }
  s += `<path d="${body}" fill="none" stroke="${LINE}" stroke-width="${sw}" stroke-linejoin="round"/>`;
  s += `<path d="M${x + w * 0.13} ${top + r + 14}V${baseY - r - 30}" stroke="${LINE}" stroke-width="1.5" opacity=".35"/>`;
  // crimp seal with knurling, flip-off cap hatched in the signal colour
  s += `<rect x="${cx - capW / 2}" y="${yCap}" width="${capW}" height="${crimpH}" fill="${BG}" stroke="${LINE}" stroke-width="${sw}"/>`;
  for (let i = 1; i < 12; i++) s += `<path d="M${cx - capW / 2 + (capW / 12) * i} ${yCap + crimpH * 0.5}V${yCap + crimpH - 3}" stroke="${LINE}" stroke-width="1.2" opacity=".5"/>`;
  const cx0 = cx - capW * 0.56, cw = capW * 1.12;
  s += `<rect x="${cx0}" y="${capTop}" width="${cw}" height="${capH}" fill="${BG}" stroke="${SIG}" stroke-width="${sw}"/>`;
  for (let i = 1; i < 14; i++) s += `<path d="M${cx0 + (cw / 14) * i - 6} ${capTop + capH}l12 ${-capH}" stroke="${SIG}" stroke-width="1.5" opacity=".8"/>`;
  if (label) {
    const lx = x + sw / 2, lw = w - sw, lh = h * 0.42, ly = baseY - h * 0.79;
    s += `<rect x="${lx}" y="${ly}" width="${lw}" height="${lh}" fill="${BG}" stroke="${LINE}" stroke-width="1.5"/>`;
    s += T(brand, 'mono', 12, lx + 16, ly + 28, 'start', MUTED, 3);
    s += fit(label.name.toUpperCase(), 'display', 30, lw - 32, lx + 16, ly + 68, 'start', LINE, -0.5);
    s += `<path d="M${lx + 16} ${ly + 84}H${lx + lw - 16}" stroke="${DIM}" stroke-width="1"/>`;
    if (label.amount) s += T(label.amount, 'dot', 32, lx + 16, ly + 126, 'start', SIG, 1);
    // QR-like block and batch ticks
    const q = Math.min(54, lh - 110);
    if (q > 24) {
      const qx = lx + lw - 16 - q, qy = ly + lh - 16 - q;
      for (let i = 0; i < 49; i++) if ((i * 37 + (label.name.length * 13)) % 3 !== 0) s += `<rect x="${(qx + (i % 7) * (q / 7)).toFixed(1)}" y="${(qy + Math.floor(i / 7) * (q / 7)).toFixed(1)}" width="${(q / 7 - 1).toFixed(1)}" height="${(q / 7 - 1).toFixed(1)}" fill="${LINE}"/>`;
    }
    s += T('RUO', 'mono', 11, lx + 16, ly + lh - 18, 'start', MUTED, 3);
  }
  // centre line
  s += `<path d="M${cx} ${capTop - 34}V${baseY + 34}" stroke="${DIM}" stroke-width="1" stroke-dasharray="18 6 3 6"/>`;
  return { svg: s, top, capTop, yCap, x, w, baseY };
}

const art = {
  vial(p) {
    const v = vial(560, 900, 300, 470, { label: { name: p.name, amount: p.amount }, tint: p.tint });
    return sheet(p, v.svg + dimV(330, v.capTop, 900, 'H 48.8') + dimH(v.x, v.x + v.w, 950, 'D 22.0') +
      callout(700, v.capTop + 16, 850, 250, 'FLIP-OFF SEAL', '20 MM / ALUMINIUM') + callout(712, 600, 850, 520, 'BATCH LABEL', 'ID + QR CODE') + callout(700, 860, 850, 790, p.kind === 'blend' ? 'CO-LYOPHILISED' : 'LYOPHILISED CAKE', p.amount.toUpperCase()));
  },
  water(p) {
    const v = vial(560, 900, 270, 540, { cake: false, liquid: 0.84, label: { name: 'Bac Water', amount: p.amount } });
    return sheet(p, v.svg + dimV(345, v.capTop, 900, 'H 58.0') + dimH(v.x, v.x + v.w, 950, 'D 24.0') +
      callout(685, v.capTop + 16, 850, 210, 'FLIP-OFF SEAL', 'MULTI-ENTRY STOPPER') + callout(696, 450, 850, 420, 'FILL LINE', p.amount.toUpperCase()) + callout(690, 840, 850, 770, '0.9 % BENZYL ALCOHOL', 'STERILE DILUENT'));
  },
  emptyvial(p) {
    const a = vial(330, 900, 170, 270, { cake: false, sw: 2.5 }), b = vial(860, 900, 170, 270, { cake: false, sw: 2.5 }), c = vial(595, 900, 230, 400, { cake: false });
    return sheet(p, a.svg + b.svg + c.svg + dimH(c.x, c.x + c.w, 950, 'D 22.0') + callout(700, 640, 900, 420, 'TYPE I BOROSILICATE', 'DEPYROGENATED') + callout(c.x + 20, c.capTop + 14, 300, 300, 'BUTYL STOPPER', 'FLIP-OFF CAP'));
  },
  syringe(p) {
    const ticks = Array.from({ length: 26 }, (_, i) => `<path d="M${470 + i * 13} 600v${i % 5 === 0 ? 34 : 18}" stroke-width="1.5"/>`).join('');
    return sheet(p, `<g transform="rotate(-22 600 600)" stroke="${LINE}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" fill="none">
<rect x="320" y="560" width="480" height="80" fill="${LINE}" fill-opacity=".035"/>
<path d="M800 582h48l24 12v12l-24 12h-48"/><path d="M872 600h190" stroke-width="2" stroke="${SIG}"/>
<rect x="288" y="548" width="32" height="104"/><path d="M288 600H150"/><rect x="118" y="556" width="32" height="88" stroke="${SIG}"/>
<rect x="444" y="564" width="18" height="72" fill="${LINE}" stroke="none"/><path d="M320 600H444" stroke-dasharray="6 6" stroke-width="1.5"/>${ticks}
</g>` + callout(990, 440, 880, 300, '29 G x 12.7 MM', 'FIXED NEEDLE') + callout(560, 610, 700, 800, '1.00 ML BARREL', '0.01 ML GRADUATION') + callout(215, 775, 330, 880, 'PLUNGER', 'LATEX-FREE'));
  },
  pads(p) {
    const perf = Array.from({ length: 14 }, (_, i) => `<path d="M${392 + i * 30} 420v14M${392 + i * 30} 766v14" stroke-width="1.5"/>`).join('');
    return sheet(p, `<g stroke="${LINE}" stroke-width="3" fill="none" stroke-linejoin="round"><rect x="380" y="420" width="420" height="360" fill="${LINE}" fill-opacity=".035"/>${perf}
<rect x="440" y="480" width="300" height="240" stroke-dasharray="8 8" stroke-width="1.5"/><path d="M800 420l60 -50H440l-60 50M860 370v360l-60 50" stroke-width="2"/></g>
${T('70', 'dot', 150, 560, 650, 'middle', SIG, 2)}${T('%', 'dot', 70, 680, 650, 'middle', SIG)}${T('ISOPROPYL ALCOHOL', 'mono', 15, 590, 695, 'middle', LINE, 3)}` +
      dimH(380, 800, 840, 'W 60.0') + dimV(320, 420, 780, 'H 50.0') + callout(830, 400, 930, 290, 'STERILE PAD', 'INDIVIDUALLY SEALED'));
  },
  caps(p) {
    const cap = (cx, cy, s) => `<g stroke="${LINE}" stroke-width="${3 * s}" fill="none" stroke-linejoin="round"><ellipse cx="${cx}" cy="${cy + 76 * s}" rx="${124 * s}" ry="${36 * s}"/><path d="M${cx - 124 * s} ${cy}v${76 * s}M${cx + 124 * s} ${cy}v${76 * s}"/><ellipse cx="${cx}" cy="${cy}" rx="${124 * s}" ry="${36 * s}" fill="${BG}"/><ellipse cx="${cx}" cy="${cy - 5 * s}" rx="${88 * s}" ry="${25 * s}" stroke="${SIG}" fill="${BG}"/>${Array.from({ length: 13 }, (_, i) => `<path d="M${cx - 108 * s + i * 18 * s} ${cy + 46 * s}v${44 * s}" stroke-width="${1.5 * s}" opacity=".55"/>`).join('')}</g>`;
    return sheet(p, cap(360, 760, 0.78) + cap(850, 770, 0.78) + cap(600, 620, 1.05) + dimH(470, 730, 780, 'D 20.0') + callout(600, 612, 880, 420, 'FLIP-OFF BUTTON', 'POLYPROPYLENE') + callout(476, 680, 300, 480, 'CRIMP SKIRT', 'ALUMINIUM'));
  },
};

// Second gallery image: the specification plate.
function plate(p) {
  const rows = [['CAS', p.cas || 'N/A'], ['FORMULA', p.formula || 'N/A'], ['MOL. WEIGHT', p.mw ? `${p.mw.toFixed(2)} G/MOL` : 'N/A'], ['FORM', p.kindLabel], ['SIZES', p.sizes.map((s) => s[0]).join(' / ').toUpperCase()]];
  let inner = T('SPECIFICATION', 'mono', 15, 78, 200, 'start', SIG, 4);
  inner += T(p.mw ? p.mw.toFixed(2) : p.amount, 'dot', 190, 78, 420, 'start', LINE, 2) + T(p.mw ? 'G/MOL' : 'UNIT', 'mono', 18, 82, 462, 'start', MUTED, 4);
  rows.forEach((r, i) => {
    const y = 600 + i * 74;
    inner += `<path d="M78 ${y - 46}H1122" stroke="${GRID2}" stroke-width="1.5"/>` + T(r[0], 'mono', 16, 78, y, 'start', MUTED, 3) + fit(r[1], 'mono', 26, 720, 1122, y, 'end', LINE, 1);
  });
  // bar-code style strip from the product code
  let bars = '';
  let seed = [...p.code].reduce((a, c) => a + c.charCodeAt(0), 0);
  for (let i = 0, x = 620; x < 1118; i++) { seed = (seed * 31 + 7) % 997; const w = 2 + (seed % 4) * 2; bars += `<rect x="${x}" y="250" width="${w}" height="${i % 9 === 0 ? 210 : 170}" fill="${i % 9 === 0 ? SIG : LINE}"/>`; x += w + 3 + (seed % 3) * 2; }
  return sheet(p, inner + bars);
}

fs.mkdirSync(OUT, { recursive: true });
let n = 0;
for (const item of catalog.products) {
  const slug = item.slug || slugify(item.name);
  const p = {
    ...item,
    code: `LV-${slug.replace(/[^a-z0-9]/g, '').slice(0, 6).toUpperCase()}`,
    amount: item.sizes[item.sizes.length > 1 ? 1 : 0][0],
    kindLabel: item.kind === 'water' ? 'STERILE LIQUID' : item.kind === 'supply' ? 'STERILE CONSUMABLE' : item.kind === 'blend' ? 'LYOPHILISED BLEND' : 'LYOPHILISED POWDER',
  };
  fs.writeFileSync(path.join(OUT, `${slug}.svg`), (art[item.art] || art.vial)(p));
  fs.writeFileSync(path.join(OUT, `${slug}-2.svg`), plate(p));
  n += 2;
}
console.log(`Wrote ${n} placeholder images to public/img/products`);
