#!/usr/bin/env node
'use strict';
// Generates the line-art product placeholders: public/img/products/<slug>.svg and <slug>-2.svg.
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
  serif: F('instrument-serif/files/instrument-serif-latin-400-normal.woff'),
  mono: F('geist-mono/files/geist-mono-latin-400-normal.woff'),
  sans: F('geist-sans/files/geist-sans-latin-600-normal.woff'),
};
const INK = '#14110f', ACCENT = '#0e5c56', BG = '#ebe6da', BG2 = '#e2dccd', PAPER = '#f7f4ec', MUTED = '#8a8376';
const brand = process.env.BRAND_NAME || 'Lyovane';

const ascii = (s) => String(s).replace(/β/g, 'b').replace(/α/g, 'a').replace(/γ/g, 'g').replace(/[−–]/g, '-').replace(/·/g, '-').replace(/×/g, 'x').replace(/[^\x20-\x7e]/g, '');
// Text as an SVG path. anchor: start | middle | end. Returns { d, width }.
function text(str, font, size, x, y, anchor = 'start', spacing = 0) {
  const run = fonts[font].layout(ascii(str));
  const scale = size / fonts[font].unitsPerEm;
  let width = 0;
  run.glyphs.forEach((g, i) => { width += run.positions[i].xAdvance * scale + spacing; });
  width -= spacing;
  let cx = anchor === 'middle' ? x - width / 2 : anchor === 'end' ? x - width : x;
  let d = '';
  run.glyphs.forEach((g, i) => {
    d += g.path.scale(scale, -scale).translate(cx, y).toSVG();
    cx += run.positions[i].xAdvance * scale + spacing;
  });
  return { d: d.replace(/-?\d+\.\d+/g, (m) => String(Math.round(Number(m) * 10) / 10)), width };
}
const T = (str, font, size, x, y, anchor, fill = INK, spacing = 0) => `<path d="${text(str, font, size, x, y, anchor, spacing).d}" fill="${fill}"/>`;
// Shrinks the size until the text fits the given width.
function fit(str, font, size, maxW, x, y, anchor, fill) {
  let s = size;
  while (s > 14 && text(str, font, s, 0, 0).width > maxW) s -= 2;
  return T(str, font, s, x, y, anchor, fill);
}

const frame = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 1200" width="1200" height="1200">
<rect width="1200" height="1200" fill="${BG}"/>
<rect y="900" width="1200" height="300" fill="${BG2}"/>
<path d="M0 900H1200" stroke="${INK}" stroke-opacity=".18" stroke-width="2"/>
${inner}
</svg>`;
const corner = (code) => `${T(brand.toUpperCase(), 'mono', 22, 70, 92, 'start', MUTED, 4)}${T(code, 'mono', 22, 1130, 92, 'end', MUTED, 3)}`;

// A crimped serum vial. opts: h (body height), fill kind, tint.
function vial(cx, baseY, w, h, { label, cake = true, liquid = 0, tint, scale = 1 } = {}) {
  const x = cx - w / 2, top = baseY - h, neckW = w * 0.46, capW = w * 0.62, r = w * 0.13;
  const sh = w * 0.16;                       // shoulder height
  const neckH = w * 0.12, crimpH = w * 0.2, capH = w * 0.13;
  const yShoulder = top, yNeck = top - sh, yCrimp = yNeck - neckH, yCap = yCrimp - crimpH;
  const sw = 5 * scale;
  let s = '';
  // soft contact shadow
  s += `<ellipse cx="${cx}" cy="${baseY + 6}" rx="${w * 0.62}" ry="${14 * scale}" fill="${INK}" opacity=".10"/>`;
  // glass body
  const body = `M${x} ${yShoulder + r}Q${x} ${yShoulder} ${cx - neckW / 2} ${yNeck}V${yCrimp}H${cx + neckW / 2}V${yNeck}Q${x + w} ${yShoulder} ${x + w} ${yShoulder + r}V${baseY - r}Q${x + w} ${baseY} ${x + w - r} ${baseY}H${x + r}Q${x} ${baseY} ${x} ${baseY - r}Z`;
  s += `<path d="${body}" fill="${PAPER}" fill-opacity=".55"/>`;
  if (liquid) {
    const ly = baseY - h * liquid;
    s += `<path d="M${x + sw} ${ly}H${x + w - sw}V${baseY - r}Q${x + w - sw} ${baseY - sw} ${x + w - r} ${baseY - sw}H${x + r}Q${x + sw} ${baseY - sw} ${x + sw} ${baseY - r}Z" fill="${ACCENT}" fill-opacity=".10"/>`;
    s += `<path d="M${x + sw} ${ly}Q${cx} ${ly + 10 * scale} ${x + w - sw} ${ly}" fill="none" stroke="${ACCENT}" stroke-width="${3 * scale}"/>`;
  }
  if (cake) {
    const ch = h * 0.16, cy = baseY - ch;
    const col = tint === 'blue' ? '#2f6f8f' : INK;
    s += `<path d="M${x + sw + 4} ${cy + 8}Q${cx - w * 0.2} ${cy - 10} ${cx} ${cy + 2}T${x + w - sw - 4} ${cy + 6}V${baseY - r}Q${x + w - sw - 4} ${baseY - sw - 4} ${x + w - r} ${baseY - sw - 4}H${x + r}Q${x + sw + 4} ${baseY - sw - 4} ${x + sw + 4} ${baseY - r}Z" fill="${col}" fill-opacity="${tint === 'blue' ? 0.32 : 0.10}"/>`;
    for (let i = 0; i < 26; i++) {       // stippled lyophilised cake
      const px = x + sw + 14 + ((i * 53) % (w - 2 * sw - 28)), py = cy + 14 + ((i * 29) % Math.max(10, ch - 26));
      s += `<circle cx="${px.toFixed(0)}" cy="${py.toFixed(0)}" r="${2 * scale}" fill="${col}" opacity=".45"/>`;
    }
  }
  s += `<path d="${body}" fill="none" stroke="${INK}" stroke-width="${sw}" stroke-linejoin="round"/>`;
  // highlight
  s += `<path d="M${x + w * 0.12} ${yShoulder + r + 10}V${baseY - r - 30}" stroke="${PAPER}" stroke-width="${7 * scale}" stroke-linecap="round" opacity=".9"/>`;
  // crimp and flip-off cap
  s += `<rect x="${cx - capW / 2}" y="${yCap}" width="${capW}" height="${crimpH}" rx="${4 * scale}" fill="${BG2}" stroke="${INK}" stroke-width="${sw}"/>`;
  for (let i = 1; i < 9; i++) s += `<path d="M${cx - capW / 2 + (capW / 9) * i} ${yCap + crimpH * 0.55}V${yCap + crimpH - 4}" stroke="${INK}" stroke-width="${2 * scale}" opacity=".5"/>`;
  s += `<rect x="${cx - capW * 0.56}" y="${yCap - capH}" width="${capW * 1.12}" height="${capH}" rx="${6 * scale}" fill="${ACCENT}" stroke="${INK}" stroke-width="${sw}"/>`;
  if (label) {
    const lw = w - sw, lh = h * (label.tall ? 0.5 : 0.44), lx = x + sw / 2, ly = baseY - h * (cake || liquid ? 0.8 : 0.78);
    s += `<rect x="${lx}" y="${ly}" width="${lw}" height="${lh}" fill="${PAPER}"/><path d="M${lx} ${ly}H${lx + lw}M${lx} ${ly + lh}H${lx + lw}" stroke="${INK}" stroke-width="${3 * scale}"/>`;
    s += T(brand.toUpperCase(), 'mono', 17 * scale, lx + 22 * scale, ly + 38 * scale, 'start', MUTED, 3 * scale);
    s += fit(label.name, 'serif', 56 * scale, lw - 44 * scale, lx + 22 * scale, ly + 100 * scale, 'start', INK);
    s += `<path d="M${lx + 22 * scale} ${ly + 122 * scale}H${lx + lw - 22 * scale}" stroke="${INK}" stroke-width="${1.5 * scale}" opacity=".4"/>`;
    if (label.amount) s += T(label.amount, 'mono', 30 * scale, lx + 22 * scale, ly + 166 * scale, 'start', ACCENT);
    s += T(label.line || 'RESEARCH USE ONLY', 'mono', 13 * scale, lx + 22 * scale, ly + lh - 20 * scale, 'start', MUTED, 2 * scale);
    // batch code ticks
    for (let i = 0; i < 14; i++) s += `<rect x="${lx + lw - 24 * scale - i * 7 * scale}" y="${ly + 142 * scale}" width="${(i % 3 === 0 ? 4 : 2) * scale}" height="${28 * scale}" fill="${INK}" opacity=".75"/>`;
  }
  return s;
}

const art = {
  vial: (p) => frame(corner(p.code) + vial(600, 900, 330, 500, { label: { name: p.name, amount: p.amount }, tint: p.tint })),
  water: (p) => frame(corner(p.code) + vial(600, 900, 300, 590, { cake: false, liquid: 0.84, label: { name: 'Bacteriostatic Water', amount: p.amount, line: '0.9% BENZYL ALCOHOL', tall: false } })),
  emptyvial: (p) => frame(corner(p.code) + vial(380, 900, 190, 300, { cake: false, scale: 0.7 }) + vial(820, 900, 190, 300, { cake: false, scale: 0.7 }) + vial(600, 900, 250, 420, { cake: false, scale: 0.85 })),
  syringe: (p) => frame(corner(p.code) + `<ellipse cx="600" cy="906" rx="430" ry="12" fill="${INK}" opacity=".08"/>
<g transform="rotate(-24 600 640)" stroke="${INK}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round" fill="none">
<rect x="330" y="600" width="430" height="80" rx="8" fill="${PAPER}" fill-opacity=".6"/>
<path d="M760 622h46l22 12v12l-22 12h-46"/><path d="M828 640h170" stroke-width="3"/>
<rect x="300" y="588" width="30" height="104" rx="5" fill="${BG2}"/>
<path d="M300 640H170"/><rect x="140" y="596" width="30" height="88" rx="6" fill="${ACCENT}"/>
<rect x="330" y="606" width="120" height="68" fill="${INK}" fill-opacity=".12" stroke="none"/>
<rect x="450" y="604" width="16" height="72" fill="${INK}" stroke="none"/>
${Array.from({ length: 21 }, (_, i) => `<path d="M${480 + i * 13} 600v${i % 5 === 0 ? 30 : 16}" stroke-width="2"/>`).join('')}
</g>` + T('1 mL  -  29 G x 12.7 mm', 'mono', 26, 600, 1010, 'middle', INK, 2)),
  pads: (p) => frame(corner(p.code) + `<ellipse cx="600" cy="906" rx="360" ry="12" fill="${INK}" opacity=".08"/>
<g stroke="${INK}" stroke-width="5" stroke-linejoin="round">
<path d="M330 470l90-70h440v430l-90 70H330z" fill="${PAPER}"/><path d="M330 470h440v430M770 470l90-70" fill="none"/>
<rect x="390" y="560" width="320" height="230" fill="${BG}" />
</g>${T('ISOPROPYL ALCOHOL', 'mono', 20, 550, 620, 'middle', MUTED, 3)}${T('70%', 'serif', 110, 550, 730, 'middle', ACCENT)}${T('STERILE PREP PADS', 'mono', 18, 550, 768, 'middle', INK, 3)}
<g transform="rotate(-12 930 820)" stroke="${INK}" stroke-width="4"><rect x="850" y="760" width="170" height="130" rx="4" fill="${PAPER}"/>${Array.from({ length: 12 }, (_, i) => `<path d="M${858 + i * 14} 760v10M${858 + i * 14} 880v10" stroke-width="2"/>`).join('')}<rect x="885" y="795" width="100" height="60" fill="none" stroke-width="2" stroke-dasharray="6 6"/></g>`),
  caps: (p) => {
    const cap = (cx, cy, s) => `<g stroke="${INK}" stroke-width="${5 * s}" stroke-linejoin="round"><ellipse cx="${cx}" cy="${cy + 70 * s}" rx="${120 * s}" ry="${34 * s}" fill="${BG2}"/><path d="M${cx - 120 * s} ${cy}v${70 * s}M${cx + 120 * s} ${cy}v${70 * s}" /><rect x="${cx - 120 * s}" y="${cy}" width="${240 * s}" height="${70 * s}" fill="${BG2}" stroke="none"/><ellipse cx="${cx}" cy="${cy}" rx="${120 * s}" ry="${34 * s}" fill="${PAPER}"/><ellipse cx="${cx}" cy="${cy - 6 * s}" rx="${86 * s}" ry="${24 * s}" fill="${ACCENT}"/>${Array.from({ length: 11 }, (_, i) => `<path d="M${cx - 100 * s + i * 20 * s} ${cy + 44 * s}v${40 * s}" stroke-width="${2 * s}" opacity=".5"/>`).join('')}</g>`;
    return frame(corner(p.code) + `<ellipse cx="600" cy="906" rx="420" ry="12" fill="${INK}" opacity=".08"/>` + cap(380, 780, 0.8) + cap(830, 790, 0.8) + cap(600, 700, 1.05) + T('20 mm  -  FLIP-OFF', 'mono', 26, 600, 1010, 'middle', INK, 2));
  },
};

// Second gallery image: a specification plate.
function plate(p) {
  const rows = [['CAS', p.cas || 'n/a'], ['FORMULA', p.formula || 'n/a'], ['MOL. WEIGHT', p.mw ? `${p.mw.toFixed(2)} g/mol` : 'n/a'], ['FORM', p.kind === 'water' ? 'Sterile liquid' : p.kind === 'supply' ? 'Consumable' : 'Lyophilised powder'], ['SIZES', p.sizes.map((s) => s[0]).join('  /  ')]];
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 1200" width="1200" height="1200"><rect width="1200" height="1200" fill="${BG}"/><rect x="110" y="110" width="980" height="980" fill="${PAPER}" stroke="${INK}" stroke-width="3"/>`;
  s += T(brand.toUpperCase(), 'mono', 22, 170, 200, 'start', MUTED, 4) + T('SPECIFICATION', 'mono', 22, 1030, 200, 'end', MUTED, 4);
  s += `<path d="M170 240H1030" stroke="${INK}" stroke-width="3"/>`;
  s += fit(p.name, 'serif', 120, 860, 170, 400, 'start', INK);
  s += fit(p.summary, 'sans', 30, 860, 170, 470, 'start', ACCENT);
  rows.forEach((r, i) => {
    const y = 600 + i * 84;
    s += `<path d="M170 ${y - 50}H1030" stroke="${INK}" stroke-width="1.5" opacity=".3"/>` + T(r[0], 'mono', 20, 170, y, 'start', MUTED, 3) + fit(r[1], 'mono', 30, 600, 1030, y, 'end', INK);
  });
  s += `<path d="M170 1000H1030" stroke="${INK}" stroke-width="3"/>` + T('FOR LABORATORY RESEARCH USE ONLY', 'mono', 18, 170, 1042, 'start', MUTED, 3);
  return s + '</svg>';
}

fs.mkdirSync(OUT, { recursive: true });
let n = 0;
for (const p of catalog.products) {
  const slug = p.slug || slugify(p.name);
  const code = slug.replace(/[^a-z0-9]/g, '').slice(0, 6).toUpperCase();
  const amount = p.sizes[p.sizes.length > 1 ? 1 : 0][0];
  const main = (art[p.art] || art.vial)({ ...p, code, amount });
  fs.writeFileSync(path.join(OUT, `${slug}.svg`), main);
  fs.writeFileSync(path.join(OUT, `${slug}-2.svg`), plate(p));
  n += 2;
}
console.log(`Wrote ${n} placeholder images to public/img/products`);
