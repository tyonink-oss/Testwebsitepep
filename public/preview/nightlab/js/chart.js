// Chromatogram. Draws the detector trace of a record from its real points, in CSS pixels (so text never
// scales), with: a pen that draws once at constant speed, a cursor that reads any point (pointer, touch
// drag or arrow keys), integrated-peak marks linked to a table, and a full scale / baseline switch that
// zooms by interpolating the scale factor. Used large on certificates and as a strip under the vial.

import { ease, token, reducedMotion } from './motion.js';

const NS = 'http://www.w3.org/2000/svg';
const el = (name, attrs = {}, parent) => { const n = document.createElementNS(NS, name); for (const k in attrs) n.setAttribute(k, attrs[k]); if (parent) parent.appendChild(n); return n; };
const fmt = (v, d) => v.toFixed(d);
let uid = 0;

function niceStep(span, target) {
  const raw = span / target, mag = Math.pow(10, Math.floor(Math.log10(raw))), n = raw / mag;
  return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * mag;
}

export function createChart(plot, data, opts = {}) {
  const pts = data.points, peaks = data.peaks, run = data.run_min, yMaxData = data.y_max_mAU;
  const strip = !!opts.strip;
  const id = 'chart' + (++uid);
  const M = strip ? { l: 46, r: 6, t: 22, b: 30 } : { l: 52, r: 14, t: 40, b: 62 };
  const svg = el('svg', { class: 'chart__svg', 'aria-hidden': 'true' }, plot);
  const defs = el('defs', {}, svg);
  const clipPlot = el('rect', {}, el('clipPath', { id: id + 'a' }, defs));
  const clipPen = el('rect', {}, el('clipPath', { id: id + 'b' }, defs));
  const gGrid = el('g', { class: 'chart__grid' }, svg);
  const gTicksY = el('g', {}, svg), gTicksX = el('g', {}, svg);
  const unitY = el('text', { class: 'chart__unit' }, svg), unitX = el('text', { class: 'chart__unit', 'text-anchor': 'end' }, svg);
  const axis = el('line', { class: 'chart__axis' }, svg);
  const gClip = el('g', { 'clip-path': `url(#${id}a)` }, svg);
  const gPen = el('g', { 'clip-path': `url(#${id}b)` }, gClip);
  const area = el('path', { class: 'chart__area' }, gPen);
  const trace = el('path', { class: 'chart__trace' }, gPen);
  const gPeaks = el('g', {}, svg);
  const gCross = el('g', { class: 'chart__cross' }, svg);
  const crossLine = el('line', {}, gCross), crossDot = el('circle', { r: 4 }, gCross);
  const pen = el('circle', { class: 'chart__pen', r: 3 }, svg);

  let W = 0, H = 0, pw = 0, ph = 0;
  let zoom = 1, progress = opts.progress ?? 1, cursor = -1, active = -1, zoomAnim = 0;
  const main = peaks.findIndex((p) => p.is_main);
  const peakEls = peaks.map((p, i) => {
    const g = el('g', { class: 'chart__peak' + (p.is_main ? ' is-main' : '') }, gPeaks);
    el('line', {}, g);
    const t = el('text', { 'text-anchor': 'middle' }, g);
    t.textContent = strip ? (p.is_main ? `${p.name} · ${fmt(p.rt, 2)} min` : '') : (p.is_main ? `${i + 1}  ${p.name}` : String(i + 1));
    return g;
  });

  const yTop = () => yMaxData * 1.1 / zoom;
  const X = (t) => M.l + t / run * pw;
  const Y = (v) => M.t + ph - Math.min(1.5, v / yTop()) * ph;
  const indexAt = (t) => Math.max(0, Math.min(pts.length - 1, Math.round(t / run * (pts.length - 1))));

  function ticks(z) {
    const top = yMaxData * 1.1 / z, step = niceStep(top, strip ? 2 : 4), out = [];
    for (let v = 0; v <= top * 1.0001; v += step) out.push(Math.round(v * 1000) / 1000);
    return out;
  }
  let tickSet = new Map();   // value -> {line, text, alpha}
  function layoutTicksY(targetZoom) {
    const want = new Set(ticks(targetZoom ?? zoom));
    for (const v of want) if (!tickSet.has(v)) {
      const line = v === 0 ? null : el('line', {}, gGrid);
      const text = el('text', { class: 'chart__tick', 'text-anchor': 'end' }, gTicksY);
      text.textContent = v >= 100 || Number.isInteger(v) ? String(v) : fmt(v, 1);
      tickSet.set(v, { line, text });
    }
    for (const [v, t] of tickSet) {
      const y = M.t + ph - (v / yTop()) * ph, inside = y >= M.t - 1 && y <= M.t + ph + 1, keep = want.has(v);
      const op = inside && keep ? 1 : 0;
      if (t.line) { t.line.setAttribute('x1', M.l); t.line.setAttribute('x2', M.l + pw); t.line.setAttribute('y1', y); t.line.setAttribute('y2', y); t.line.style.opacity = inside ? (keep ? 1 : 0.4) : 0; }
      t.text.setAttribute('x', M.l - 10); t.text.setAttribute('y', y + 5); t.text.style.opacity = op;
      if (!keep && !zoomAnim) { t.line?.remove(); t.text.remove(); tickSet.delete(v); }
    }
  }

  function path() {
    let d = '';
    const top = yTop();
    for (let i = 0; i < pts.length; i++) {
      const x = M.l + pts[i][0] / run * pw, y = M.t + ph - Math.min(1.6, pts[i][1] / top) * ph;
      d += (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
    }
    trace.setAttribute('d', d);
    area.setAttribute('d', d + `L${(M.l + pw).toFixed(1)} ${M.t + ph}L${M.l} ${M.t + ph}Z`);
  }

  function placePeaks() {
    peaks.forEach((p, i) => {
      const g = peakEls[i], x = X(p.rt), apex = Math.max(M.t + 2, Y(p.height));
      const line = g.firstChild, text = g.lastChild;
      line.setAttribute('x1', x); line.setAttribute('x2', x); line.setAttribute('y1', M.t + ph); line.setAttribute('y2', M.t + ph + 6);
      let tx = x, labelY = Math.max(M.t - 12, apex - 12);
      if (strip) { const half = text.getComputedTextLength() / 2 || 60; tx = Math.max(M.l + half, Math.min(M.l + pw - half, x)); labelY = M.t - 8; }
      else if (p.is_main) {
        // the main peak is named beside its apex, on the side with more room, clear of the reading cursor
        const len = text.getComputedTextLength() || 110, right = x + 14 + len < M.l + pw;
        text.setAttribute('text-anchor', right ? 'start' : 'end'); tx = right ? x + 14 : x - 14; labelY = Math.max(M.t + 16, apex + 5);
      }
      text.setAttribute('x', tx); text.setAttribute('y', labelY);
      g.classList.toggle('is-in', progress >= 1 || X(p.rt) <= M.l + progress * pw);
      g.classList.toggle('is-active', i === active);
    });
  }

  function placePen() {
    clipPen.setAttribute('x', 0); clipPen.setAttribute('y', 0); clipPen.setAttribute('height', H); clipPen.setAttribute('width', M.l + progress * pw);
    const show = progress > 0 && progress < 1;
    pen.style.opacity = show ? 1 : 0;
    if (show) { const t = progress * run, p = pts[indexAt(t)]; pen.setAttribute('cx', X(t)); pen.setAttribute('cy', Math.max(M.t, Y(p[1]))); }
    peaks.forEach((p, i) => peakEls[i].classList.toggle('is-in', progress >= 1 || X(p.rt) <= M.l + progress * pw));
  }

  function placeCursor() {
    if (cursor < 0 || strip) { gCross.classList.remove('is-on'); return; }
    const p = pts[cursor], x = X(p[0]), y = Math.max(M.t, Y(p[1]));
    crossLine.setAttribute('x1', x); crossLine.setAttribute('x2', x); crossLine.setAttribute('y1', M.t); crossLine.setAttribute('y2', M.t + ph);
    crossDot.setAttribute('cx', x); crossDot.setAttribute('cy', y);
    gCross.classList.add('is-on');
  }

  function layout() {
    const r = plot.getBoundingClientRect();
    if (!r.width) return;
    W = r.width; H = r.height; pw = W - M.l - M.r; ph = H - M.t - M.b;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    clipPlot.setAttribute('x', M.l); clipPlot.setAttribute('y', M.t - 1); clipPlot.setAttribute('width', pw); clipPlot.setAttribute('height', ph + 1);
    axis.setAttribute('x1', M.l); axis.setAttribute('x2', M.l + pw); axis.setAttribute('y1', M.t + ph + .5); axis.setAttribute('y2', M.t + ph + .5);
    gTicksX.textContent = '';
    const stepX = strip || pw / run < 22 ? 5 : pw / run < 44 ? 2 : 1;
    for (let t = 0; t <= run; t += stepX) {
      const tx = el('text', { class: 'chart__tick', x: X(t), y: M.t + ph + (strip ? 20 : 26), 'text-anchor': t === 0 ? 'start' : t === run ? 'end' : 'middle' }, gTicksX);
      tx.textContent = String(t);
    }
    // units: on the strip "min" rides on the last tick; on the large chart both axes get a full title
    unitY.setAttribute('x', strip ? M.l - 10 : 0); unitY.setAttribute('y', strip ? 10 : 14); unitY.setAttribute('text-anchor', strip ? 'end' : 'start');
    unitY.textContent = strip ? 'mAU' : 'Signal, mAU';
    if (strip) { unitX.style.display = 'none'; const last = gTicksX.lastChild; if (last) last.textContent = run + ' min'; }
    else { unitX.setAttribute('x', M.l + pw); unitX.setAttribute('y', H - 2); unitX.textContent = 'Retention time, min'; }
    layoutTicksY(); path(); placePeaks(); placePen(); placeCursor();
  }

  // ---- reading ---------------------------------------------------------------------------------------
  function nearestPeak(t) { let b = 0; peaks.forEach((p, i) => { if (Math.abs(p.rt - t) < Math.abs(peaks[b].rt - t)) b = i; }); return b; }
  function setCursor(i, source) {
    cursor = Math.max(0, Math.min(pts.length - 1, i));
    const p = pts[cursor], k = nearestPeak(p[0]);
    if (k !== active) { active = k; placePeaks(); }
    placeCursor();
    if (opts.onRead) opts.onRead({ t: p[0], v: p[1], peak: peaks[k], index: k, source });
  }
  const fromEvent = (e) => { const r = plot.getBoundingClientRect(); return indexAt((e.clientX - r.left - M.l) / pw * run); };
  if (!strip) {
    let down = false;
    plot.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' || down) setCursor(fromEvent(e), 'pointer'); });
    plot.addEventListener('pointerdown', (e) => { down = true; setCursor(fromEvent(e), 'pointer'); });
    window.addEventListener('pointerup', () => { down = false; });
    plot.addEventListener('keydown', (e) => {
      const cur = cursor < 0 ? indexAt(peaks[main].rt) : cursor;
      let next = null;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const dir = e.key === 'ArrowRight' ? 1 : -1;
        if (e.shiftKey) {
          const t = pts[cur][0], order = peaks.map((p) => p.rt);
          const cand = dir > 0 ? order.find((rt) => rt > t + 0.011) : [...order].reverse().find((rt) => rt < t - 0.011);
          next = cand === undefined ? cur : indexAt(cand);
        } else next = cur + dir;
      } else if (e.key === 'PageUp' || e.key === 'PageDown') next = cur + (e.key === 'PageUp' ? 50 : -50);
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = pts.length - 1;
      if (next !== null) { e.preventDefault(); setCursor(next, 'key'); }
    });
  }

  // ---- pen ---------------------------------------------------------------------------------------------
  function setProgress(p) { progress = Math.max(0, Math.min(1, p)); placePen(); }
  function play(duration) {
    if (reducedMotion()) { setProgress(1); if (opts.onDrawn) opts.onDrawn(); return; }
    const t0 = performance.now(), dur = duration ?? token('--t-6');             // one pass of the pen: the longest motion on the site
    const step = (now) => { const p = Math.min(1, (now - t0) / dur); setProgress(p); if (p < 1) requestAnimationFrame(step); else if (opts.onDrawn) opts.onDrawn(); };
    requestAnimationFrame(step);
  }

  // ---- scale -------------------------------------------------------------------------------------------
  function setZoom(target, animate = true) {
    cancelAnimationFrame(zoomAnim); zoomAnim = 0;
    if (!animate || reducedMotion()) { zoom = target; layoutTicksY(); layoutTicksY(); path(); placePeaks(); placePen(); placeCursor(); return; }
    const from = zoom, t0 = performance.now(), dur = token('--t-3'), e = ease('--e-standard');
    const lf = Math.log(from), lt = Math.log(target);
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur);
      zoom = Math.exp(lf + (lt - lf) * e(k));
      if (k >= 1) { zoom = target; zoomAnim = 0; } else zoomAnim = requestAnimationFrame(step);
      layoutTicksY(target); path(); placePeaks(); placePen(); placeCursor();
    };
    zoomAnim = requestAnimationFrame(step);
  }

  if ('ResizeObserver' in window) new ResizeObserver(layout).observe(plot); else window.addEventListener('resize', layout);
  layout();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(placePeaks);

  return {
    setProgress, play, setZoom, setCursor,
    get zoom() { return zoom; },
    toPeak(i, source) { setCursor(indexAt(peaks[i].rt), source || 'table'); },
    // x of the pen in CSS pixels relative to the plot element, for whoever wants to stay in step with it
    penX(p) { return M.l + p * pw; },
    get mainPeak() { return main; },
  };
}
