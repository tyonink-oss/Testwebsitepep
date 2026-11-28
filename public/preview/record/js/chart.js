// Chromatogram: drawn from the real points of the record, at screen pixels (text never scales).
// The pen draws once at constant speed (a time base is linear). Pointer, touch and keyboard read
// retention time, signal and the nearest integrated peak. Scale switch interpolates the zoom.

import { ms, easeStandard } from './motion.js';

const NS = 'http://www.w3.org/2000/svg';
const el = (n, a = {}, parent) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); if (parent) parent.appendChild(e); return e; };
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const NNBSP = '\u00A0', NPCT = '\u202F', MINUS = '\u2212';
export const fmt = (v, d) => (v < 0 ? MINUS : '') + Math.abs(v).toFixed(d);

function niceStep(range, target) {
  const raw = range / target, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * mag) return m * mag;
  return 10 * mag;
}

export function createChromatogram(plot, data, opts = {}) {
  const o = Object.assign({ compact: false, interactive: true, zoom: 25, draw: ms('--t-6') - ms('--t-2'), reduce: false }, opts);   // pen 1.4 s, labels done by 1.6 s
  const pts = data.points, peaks = data.peaks, run = data.run_min;
  const top0 = Math.ceil((data.y_max * 1.04) / 100) * 100;          // 1371.7 mAU -> 1500
  const main = peaks.find((p) => p.is_main) || peaks[0];
  // extent of the main peak in the data: where the signal leaves the baseline around its apex
  const apexI = pts.reduce((b, p, i) => (p[1] > pts[b][1] ? i : b), 0);
  let i0 = apexI, i1 = apexI; const floor = pts[apexI][1] * 0.004;
  while (i0 > 0 && pts[i0][1] > floor) i0--; while (i1 < pts.length - 1 && pts[i1][1] > floor) i1++;

  let W = 0, H = 0, m, z = 1, p = o.reduce ? 1 : 0, played = o.reduce, cursor = -1, marked = -1, zoomRaf = 0, drawRaf = 0;
  const still = plot.querySelector('.chrom-static'); if (still) still.remove();
  const svg = el('svg', { role: 'presentation', 'aria-hidden': 'true' }, plot);
  const gGrid = el('g', {}, svg), gAxis = el('g', {}, svg);
  const clipId = 'c' + Math.random().toString(36).slice(2, 8);
  const clipRect = el('rect', {}, el('clipPath', { id: clipId }, el('defs', {}, svg)));
  const gPlot = el('g', { 'clip-path': `url(#${clipId})` }, svg);
  const gPen = el('g', { class: 'pen' }, gPlot);
  const area = el('path', { class: 'area' }, gPen), trace = el('path', { class: 'trace' }, gPen);
  const penDot = el('circle', { class: 'pen-dot', r: 3, visibility: 'hidden' }, svg);
  const gPeaks = el('g', {}, svg);
  const cross = el('line', { class: 'cross', visibility: 'hidden' }, svg);
  const crossDot = el('circle', { class: 'cross-dot', r: 4, visibility: 'hidden' }, svg);
  const offLab = el('text', { class: 'off', 'text-anchor': 'end', visibility: 'hidden' }, svg);

  const sx = (t) => m.l + (t / run) * (W - m.l - m.r);
  const domTop = () => top0 / z, domMin = () => -domTop() * 0.045;
  const sy = (v) => { const a = domMin(), b = domTop(); return H - m.b - ((v - a) / (b - a)) * (H - m.t - m.b); };

  function pathD() {
    let d = '', dA = '';
    const yTop = sy(domTop()) - 4;
    for (let i = 0; i < pts.length; i++) {
      const x = sx(pts[i][0]), y = Math.max(yTop, sy(pts[i][1]));
      d += (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
      if (i >= i0 && i <= i1) dA += (i === i0 ? 'M' + x.toFixed(1) + ' ' + sy(0).toFixed(1) + 'L' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1);
    }
    dA += 'L' + sx(pts[i1][0]).toFixed(1) + ' ' + sy(0).toFixed(1) + 'Z';
    trace.setAttribute('d', d); area.setAttribute('d', dA);
  }

  function axes() {
    gGrid.replaceChildren(); gAxis.replaceChildren();
    const x0 = m.l, x1 = W - m.r, yb = H - m.b, yt = m.t;
    const step = niceStep(domTop(), o.compact ? 2 : 3.2);
    for (let v = 0; v <= domTop() + 1e-9; v += step) {
      const y = Math.round(sy(v)) + 0.5;
      if (v > 0) el('line', { class: 'gl', x1: x0, x2: x1, y1: y, y2: y }, gGrid);
      el('text', { class: 'ylab', x: x0 - 8, y: y + 4.5, 'text-anchor': 'end' }, gAxis).textContent = String(+v.toFixed(2));
    }
    el('text', { class: 'ylab', x: 0, y: yt - (o.compact ? 4 : 12), 'text-anchor': 'start' }, gAxis).textContent = 'mAU';
    el('line', { class: 'ax', x1: x0 - 0.5, x2: x0 - 0.5, y1: yt, y2: yb + 0.5 }, gAxis);
    el('line', { class: 'ax', x1: x0 - 0.5, x2: x1, y1: yb + 0.5, y2: yb + 0.5 }, gAxis);
    for (let t = 0; t <= run; t += 1) {
      const x = Math.round(sx(t)) - 0.5, big = t % 5 === 0;
      el('line', { class: 'tk', x1: x, x2: x, y1: yb, y2: yb + (big ? 7 : 4) }, gAxis);
      if (big) el('text', { x, y: yb + 21, 'text-anchor': t === 0 ? 'start' : t === run ? 'end' : 'middle' }, gAxis).textContent = t === run ? `${t}${NNBSP}min` : String(t);
    }
    if (!o.compact) el('text', { x: x1, y: yb + 38, 'text-anchor': 'end' }, gAxis).textContent = 'Retention time';
    clipRect.setAttribute('x', x0); clipRect.setAttribute('y', yt - 6); clipRect.setAttribute('width', Math.max(0, x1 - x0 + 2)); clipRect.setAttribute('height', Math.max(0, yb - yt + 6));
  }

  function labels() {
    gPeaks.replaceChildren();
    const yb = H - m.b;
    peaks.forEach((pk, i) => {
      if (o.compact && !pk.is_main) return;
      const x = Math.round(sx(pk.rt)) + 0.5, yApex = Math.max(m.t, sy(pk.height));
      const g = el('g', { class: 'pk' + (pk.is_main ? ' main' : '') + (p >= pk.rt / run ? ' is-in' : '') + (i === marked ? ' is-on' : '') }, gPeaks);
      g.dataset.i = i;
      if (pk.is_main) {
        const off = pk.height > domTop();
        const tx = x - 10, ty = Math.max(m.t + 12, yApex + 14);
        const t = el('text', { x: tx, y: ty, 'text-anchor': 'end' }, g);
        t.textContent = o.compact ? `${pk.name}, ${fmt(pk.rt, 2)}${NNBSP}min` : `${i + 1}  ${pk.name}`;
        if (!o.compact) el('text', { x: tx, y: ty + 17, 'text-anchor': 'end', style: 'font-weight:400' }, g).textContent = `${fmt(pk.rt, 2)}${NNBSP}min` + (off ? `, apex ${fmt(pk.height, 1)}${NNBSP}mAU off scale` : '');
      } else {
        const y1 = Math.min(yApex - 6, yb - 10);
        el('line', { x1: x, x2: x, y1: y1, y2: y1 - 10 }, g);
        el('text', { x, y: y1 - 15, 'text-anchor': 'middle' }, g).textContent = String(i + 1);
      }
    });
  }

  function applyPen() {
    gPen.style.clipPath = p >= 1 ? 'none' : `inset(-10px ${(W - sx(p * run)).toFixed(1)}px -10px 0)`;
    for (const g of gPeaks.children) g.classList.toggle('is-in', p >= peaks[+g.dataset.i].rt / run);
    if (p > 0 && p < 1) {
      const i = clamp(Math.round(p * (pts.length - 1)), 0, pts.length - 1);
      penDot.setAttribute('cx', sx(pts[i][0])); penDot.setAttribute('cy', Math.max(m.t, sy(pts[i][1]))); penDot.setAttribute('visibility', 'visible');
    } else penDot.setAttribute('visibility', 'hidden');
  }

  function render() {
    const r = plot.getBoundingClientRect();
    if (!r.width || !r.height) return;
    W = r.width; H = r.height;
    m = o.compact ? { l: 40, r: 6, t: 18, b: 26 } : { l: W < 520 ? 44 : 56, r: 8, t: 30, b: 44 };
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    axes(); pathD(); labels(); applyPen(); placeCursor();
  }

  // ---- reading ----
  const R = o.readout || {};
  function nearestPeak(t) { let b = 0; peaks.forEach((pk, i) => { if (Math.abs(pk.rt - t) < Math.abs(peaks[b].rt - t)) b = i; }); return b; }
  function placeCursor() {
    const on = cursor >= 0;
    cross.setAttribute('visibility', on ? 'visible' : 'hidden'); crossDot.setAttribute('visibility', on ? 'visible' : 'hidden');
    if (!on) return;
    const pt = pts[cursor], x = Math.round(sx(pt[0])) + 0.5, y = Math.max(m.t - 4, sy(pt[1]));
    cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('y1', m.t); cross.setAttribute('y2', H - m.b);
    crossDot.setAttribute('cx', x); crossDot.setAttribute('cy', y);
  }
  function read(i, viaPeak) {
    cursor = i;
    placeCursor();
    if (i < 0) {
      if (R.rt) { R.rt.textContent = R.rt.dataset.idle || ''; R.rt.classList.add('idle'); }
      if (R.sig) R.sig.textContent = ''; if (R.peak) R.peak.textContent = '';
      mark(-1); plot.removeAttribute('aria-valuetext'); return;
    }
    const pt = pts[i], k = nearestPeak(pt[0]), pk = peaks[k];
    if (R.rt) { R.rt.textContent = `${fmt(pt[0], 2)}${NNBSP}min`; R.rt.classList.remove('idle'); }
    if (R.sig) R.sig.textContent = `${fmt(pt[1], 1)}${NNBSP}mAU`;
    if (R.peak) R.peak.textContent = `${k + 1}  ${pk.name}, ${fmt(pk.area_pct, 2)}${NPCT}% of area`;
    plot.setAttribute('aria-valuenow', pt[0]);
    plot.setAttribute('aria-valuetext', `${pt[0].toFixed(2)} minutes, ${pt[1].toFixed(1)} mAU, nearest peak ${pk.name}, ${pk.area_pct.toFixed(2)} percent of area`);
    mark(k, viaPeak);
  }
  function mark(k, silent) {
    if (k === marked) return;
    marked = k;
    for (const g of gPeaks.children) g.classList.toggle('is-on', +g.dataset.i === k);
    if (o.onPeak && !silent) o.onPeak(k);
  }
  const indexAt = (clientX) => { const r = plot.getBoundingClientRect(); return clamp(Math.round(((clientX - r.left - m.l) / (W - m.l - m.r)) * (pts.length - 1)), 0, pts.length - 1); };
  const indexOfT = (t) => clamp(Math.round((t / run) * (pts.length - 1)), 0, pts.length - 1);

  if (o.interactive) {
    plot.tabIndex = 0;
    plot.setAttribute('role', 'slider'); plot.setAttribute('aria-orientation', 'horizontal');
    plot.setAttribute('aria-label', 'Chromatogram reading position'); plot.setAttribute('aria-valuemin', 0); plot.setAttribute('aria-valuemax', run);
    plot.setAttribute('aria-valuenow', main.rt);
    let touching = false;
    plot.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' || touching) read(indexAt(e.clientX)); });
    plot.addEventListener('pointerdown', (e) => { touching = true; read(indexAt(e.clientX)); });
    window.addEventListener('pointerup', () => { touching = false; });
    plot.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && document.activeElement !== plot) read(-1); });
    plot.addEventListener('blur', () => read(-1));
    plot.addEventListener('keydown', (e) => {
      let i = cursor < 0 ? indexOfT(main.rt) : cursor;
      const cur = pts[i][0];
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const dir = e.key === 'ArrowRight' ? 1 : -1;
        if (cursor < 0) { /* first key shows the main peak */ }
        else if (e.shiftKey) { const next = dir > 0 ? peaks.find((q) => q.rt > cur + 0.011) : [...peaks].reverse().find((q) => q.rt < cur - 0.011); if (next) i = indexOfT(next.rt); }
        else i = clamp(i + dir, 0, pts.length - 1);
      } else if (e.key === 'Home') i = 0;
      else if (e.key === 'End') i = pts.length - 1;
      else if (e.key === 'Escape') { read(-1); return; }
      else return;
      e.preventDefault(); read(i);
    });
  }

  // ---- pen ----
  function setProgress(v) { p = clamp(v); if (W) applyPen(); if (p >= 1) played = true; }
  function play() {
    if (played || drawRaf) return; played = true;
    if (o.reduce) { setProgress(1); return; }
    const t0 = performance.now();
    const step = (now) => { const v = clamp((now - t0) / o.draw); setProgress(v); if (v < 1) drawRaf = requestAnimationFrame(step); else { drawRaf = 0; if (o.onDrawn) o.onDrawn(); } };
    drawRaf = requestAnimationFrame(step);
  }

  // ---- scale ----
  function setZoom(target, animate = true) {
    cancelAnimationFrame(zoomRaf);
    if (!animate || o.reduce || !W) { z = target; render(); return; }
    const from = z, t0 = performance.now(), dur = ms('--t-4');
    plot.classList.add('is-zooming');
    const step = (now) => {
      const t = clamp((now - t0) / dur);
      z = Math.exp(Math.log(from) + (Math.log(target) - Math.log(from)) * easeStandard(t));
      pathD(); placeCursor();
      if (t < 1) zoomRaf = requestAnimationFrame(step);
      else { z = target; render(); plot.classList.remove('is-zooming'); }
    };
    zoomRaf = requestAnimationFrame(step);
  }

  if ('ResizeObserver' in window) new ResizeObserver(render).observe(plot); else window.addEventListener('resize', render);
  render();
  if (o.autoplay !== false && !o.reduce) {
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((es) => { if (es[0].isIntersecting) { io.disconnect(); play(); } }, { threshold: 0.3 });
      io.observe(plot);
    } else setProgress(1);
  }
  window.addEventListener('beforeprint', () => setProgress(1));

  return { setProgress, play, setZoom, read, mark: (k) => { if (k < 0) read(-1); else read(indexOfT(peaks[k].rt), true); }, get progress() { return p; }, zoomFactor: o.zoom };
}
