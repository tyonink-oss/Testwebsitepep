/*
 * The interactive chromatogram.
 *  - redrawn at the exact pixel size of its container (labels stay 13 px)
 *  - the pen draws the trace once, left to right at constant speed, when 30 % is in view
 *  - hover, drag (touch) or arrow keys read retention time, signal and the nearest peak
 *  - Full scale / Baseline x25 is one transform about the 0 mAU line, animated over 400 ms
 *  - rows of the integrated-peak table and the peak numbers on the plot mark each other
 */
import { chartSvg, layout, nearestIndex, nearestPeak, fix, ZOOM } from './chart-core.js';

const NB = ' ';
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function mountChart(root, data, opt) {
  opt = opt || {};
  const plot = root.querySelector('[data-plot]');
  if (!plot) return null;
  const pts = data.points_minutes_mAU;
  const id = opt.id || 'chart-' + Math.random().toString(36).slice(2, 7);
  const label = (plot.querySelector('svg') && plot.querySelector('svg').getAttribute('aria-label')) || '';
  const out = { rt: root.querySelector('[data-r="rt"]'), sig: root.querySelector('[data-r="sig"]'), peak: root.querySelector('[data-r="peak"]') };
  const rows = opt.rows ? Array.from(opt.rows) : [];
  const mainIdx = Math.max(0, data.peaks.findIndex((p) => p.is_main));
  const st = { i: nearestIndex(data, data.peaks[mainIdx].rt), zoom: false, reading: false, active: null, L: null, w: 0 };
  let cursor, guide, peakEls = [];

  const render = () => {
    const w = Math.round(plot.clientWidth);
    if (!w || w === st.w) return;
    st.w = w;
    const narrow = w < 560;
    const h = narrow ? +(root.dataset.heightSm || 280) : +(root.dataset.height || 440);
    const variant = narrow ? 'compact' : (root.dataset.variant || 'full');
    const o = { w, h, variant, id, label };
    plot.innerHTML = chartSvg(data, o);
    st.L = layout(data, o);
    cursor = plot.querySelector('[data-cursor]');
    guide = plot.querySelector('[data-guide]');
    peakEls = Array.from(plot.querySelectorAll('[data-peak]'));
    place();
    mark(st.active, false);
  };

  const yOf = (v) => {
    const L = st.L, yy = L.y0 - (L.y0 - L.y(v)) * (st.zoom ? ZOOM : 1);
    return Math.max(L.pad.t, Math.min(L.pad.t + L.ph, yy));
  };
  const place = () => {
    if (!cursor || !st.L) return;
    const [t, v] = pts[st.i], x = st.L.x(t);
    cursor.classList.toggle('is-on', st.reading);
    cursor.querySelector('line').setAttribute('transform', 'translate(' + x.toFixed(1) + ' 0)');
    cursor.querySelector('rect').setAttribute('transform', 'translate(' + x.toFixed(1) + ' ' + yOf(v).toFixed(1) + ')');
  };
  const read = () => {
    const [t, v] = pts[st.i], pi = nearestPeak(data, t), p = data.peaks[pi];
    if (out.rt) out.rt.textContent = fix(t, 2) + NB + 'min';
    if (out.sig) out.sig.textContent = fix(v, 1) + NB + 'mAU';
    if (out.peak) out.peak.textContent = p.name + ', ' + fix(p.area_pct, 2) + NB + '% area';
    plot.setAttribute('aria-valuenow', String(t));
    plot.setAttribute('aria-valuetext', fix(t, 2) + ' minutes, ' + fix(v, 1) + ' mAU. Nearest peak: ' + p.name + ', ' + fix(p.area_pct, 2) + ' % of the area.');
    mark(pi, false);
  };
  // mark one integrated peak: its number on the plot, a guide line, and its table row
  const mark = (pi, showGuide) => {
    st.active = pi;
    peakEls.forEach((el) => el.classList.toggle('is-active', +el.dataset.peak === pi));
    rows.forEach((r) => r.classList.toggle('is-active', +r.dataset.peakRow === pi));
    if (guide && st.L) {
      guide.classList.toggle('is-on', pi != null && !!showGuide);
      if (pi != null) guide.querySelector('line').setAttribute('transform', 'translate(' + st.L.x(data.peaks[pi].rt).toFixed(1) + ' 0)');
    }
  };
  const go = (i) => { st.i = Math.max(0, Math.min(pts.length - 1, i)); st.reading = true; place(); read(); };
  const fromPointer = (e) => {
    const r = plot.getBoundingClientRect(), L = st.L;
    const t = ((e.clientX - r.left) * (st.w / r.width) - L.pad.l) / L.pw * data.run_min;
    go(nearestIndex(data, Math.max(0, Math.min(data.run_min, t))));
  };

  plot.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' || e.buttons || e.pressure > 0) fromPointer(e); });
  plot.addEventListener('pointerdown', (e) => { fromPointer(e); });
  plot.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { st.reading = false; place(); } });
  plot.addEventListener('keydown', (e) => {
    const k = e.key;
    if (k === 'ArrowLeft' || k === 'ArrowRight') {
      const dir = k === 'ArrowLeft' ? -1 : 1;
      if (e.shiftKey) {
        const t = pts[st.i][0];
        const order = data.peaks.map((p) => p.rt).sort((a, b) => a - b);
        const next = dir > 0 ? order.find((rt) => rt > t + 0.011) : order.slice().reverse().find((rt) => rt < t - 0.011);
        if (next != null) go(nearestIndex(data, next));
      } else go(st.i + dir);
    } else if (k === 'Home') go(0);
    else if (k === 'End') go(pts.length - 1);
    else if (k === 'PageUp') go(st.i + 25);
    else if (k === 'PageDown') go(st.i - 25);
    else return;
    e.preventDefault();
  });
  plot.addEventListener('blur', () => { st.reading = false; place(); });

  // scale switch
  const scaleBtns = Array.from(root.querySelectorAll('[data-scale]'));
  scaleBtns.forEach((b) => b.addEventListener('click', () => {
    st.zoom = b.dataset.scale === 'zoom';
    root.classList.toggle('is-zoom', st.zoom);
    scaleBtns.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    place();
  }));

  // table rows mark their peak on the plot
  rows.forEach((r) => {
    const pi = +r.dataset.peakRow;
    const on = () => mark(pi, true), off = () => mark(null, false);
    r.addEventListener('pointerenter', on);
    r.addEventListener('pointerleave', off);
    r.addEventListener('focusin', on);
    r.addEventListener('focusout', off);
  });

  render();
  if ('ResizeObserver' in window) new ResizeObserver(render).observe(plot);
  else window.addEventListener('resize', render);

  // the pen draws once
  if (opt.draw !== false && !reduceMotion() && 'IntersectionObserver' in window) {
    root.classList.add('is-armed');
    const io = new IntersectionObserver((es) => {
      if (!es[0].isIntersecting) return;
      io.disconnect();
      requestAnimationFrame(() => requestAnimationFrame(() => {
        root.classList.add('is-drawing');
        setTimeout(() => {
          root.classList.remove('is-armed', 'is-drawing');
          if (rows.length) { mark(mainIdx, false); setTimeout(() => { if (st.active === mainIdx && !st.reading) mark(null, false); }, 1200); }
        }, 1400 + 240);
      }));
    }, { threshold: 0.3 });
    io.observe(plot);
  }
  return { render };
}
