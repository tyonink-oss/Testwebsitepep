// The chromatogram: one component for the strip in the home stage, the example on the home page
// and the large viewer on the certificate. The trace, axes and peak labels are in the markup
// (complete without script); this module adds the pen, the read-out, the scale switch and keyboard access.
// The pen is a clip on the stretched SVG, so pen position and visible trace end are the same number at any width.

import { ms, easing, reducedMotion } from './motion.js';

const nb = ' ';
const fix = (n, d) => Number(n).toFixed(d);

export function createChrom(root, data, options = {}) {
  const plot = root.querySelector('.chrom__plot');
  const svg = root.querySelector('.chrom__svg');
  const zoomG = root.querySelector('.chrom__zoom');
  const cursor = root.querySelector('.chrom__cursor');
  const dot = root.querySelector('.chrom__dot');
  const pen = root.querySelector('.chrom__pen');
  const labels = [...root.querySelectorAll('.chrom__peak')];
  const yticks = [...root.querySelectorAll('.chrom__ytick')];
  const yFull = Number(root.dataset.ymax), zoomFactor = Number(root.dataset.zoom), run = data.run;
  const pts = data.points, peaks = data.peaks, n = pts.length;
  const out = options.readout || {};
  const interactive = plot.hasAttribute('tabindex');
  let w = 1, h = 1, scale = 1, index = -1, drawn = options.startDrawn !== false, drawing = false, zoomAnim = null;
  const listeners = { read: [] };

  const measure = () => { const r = plot.getBoundingClientRect(); w = r.width; h = r.height; if (index >= 0) place(); };
  new ResizeObserver(measure).observe(plot);
  measure();

  const yMax = () => yFull / scale;
  const valueAt = (t) => { const i = Math.max(0, Math.min(n - 1, t / run * (n - 1))), a = Math.floor(i), b = Math.min(n - 1, a + 1); return pts[a][1] + (pts[b][1] - pts[a][1]) * (i - a); };
  const nearestPeak = (t) => peaks.reduce((best, p) => (Math.abs(p.rt - t) < Math.abs(best.rt - t) ? p : best), peaks[0]);
  const apexIndex = (p) => { let best = 0, bv = -1; const c = Math.round(p.rt / run * (n - 1)); for (let i = Math.max(0, c - 8); i <= Math.min(n - 1, c + 8); i++) if (pts[i][1] > bv) { bv = pts[i][1]; best = i; } return best; };

  // ---- pen ----
  function setPen(p) {
    svg.style.clipPath = p >= 1 ? '' : `inset(0 ${((1 - p) * 100).toFixed(3)}% 0 0)`;
    const t = p * run;
    if (pen) { const v = valueAt(t); pen.style.transform = `translate(${(p * w).toFixed(1)}px, ${(Math.max(0, 1 - v / yMax()) * h).toFixed(1)}px)`; }
    for (const el of labels) el.classList.toggle('is-waiting', Number(el.dataset.rt) > t + 1e-6);
    root.classList.toggle('is-drawing', p > 0 && p < 1);
  }
  function hold() { drawn = false; setPen(0); }
  function drawOnce() {
    if (drawing || drawn) return Promise.resolve();
    drawing = true;
    const dur = reducedMotion() ? 0 : ms('--t-6');
    return new Promise((done) => {
      if (!dur) { setPen(1); drawn = true; drawing = false; done(); return; }
      const t0 = performance.now();
      const step = (now) => {
        const p = Math.min(1, (now - t0) / dur);      // linear: retention time is a time base
        setPen(p);
        if (p < 1) requestAnimationFrame(step); else { drawn = true; drawing = false; done(); }
      };
      requestAnimationFrame(step);
    });
  }

  // ---- read-out ----
  function place() {
    const [t, v] = pts[index];
    const x = t / run * w, y = Math.max(0, Math.min(1, 1 - v / yMax())) * h;
    cursor.style.transform = `translateX(${x.toFixed(1)}px)`;
    dot.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  }
  function read(i, source) {
    index = Math.max(0, Math.min(n - 1, i));
    const [t, v] = pts[index], pk = nearestPeak(t);
    root.classList.add('is-reading');
    place();
    if (out.rt) out.rt.textContent = `${fix(t, 2)}${nb}min`;
    if (out.signal) out.signal.textContent = `${fix(v, 1)}${nb}mAU`;
    if (out.peak) out.peak.textContent = `${pk.name} at ${fix(pk.rt, 2)}${nb}min, ${fix(pk.area_pct, 2)}${nb}% of area`;
    const on = Math.abs(pk.rt - t) <= 0.3 ? pk : null;
    for (const el of labels) el.classList.toggle('is-marked', !!on && Number(el.dataset.rt) === on.rt);
    root.classList.toggle('has-mark', !!on && !on.is_main);
    if (interactive) {
      plot.setAttribute('aria-valuenow', fix(t, 2));
      plot.setAttribute('aria-valuetext', `${fix(t, 2)} minutes, ${fix(v, 1)} mAU. Nearest peak: ${pk.name}, ${fix(pk.area_pct, 2)} percent of area.`);
    }
    for (const fn of listeners.read) fn({ t, v, peak: on, source });
  }
  const indexFromEvent = (e) => { const r = plot.getBoundingClientRect(); return Math.round((e.clientX - r.left) / r.width * (n - 1)); };

  if (interactive) {
    let down = false;
    plot.addEventListener('pointerdown', (e) => { down = true; plot.setPointerCapture(e.pointerId); read(indexFromEvent(e), 'pointer'); });
    plot.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' || down) read(indexFromEvent(e), 'pointer'); });
    const up = (e) => { down = false; try { plot.releasePointerCapture(e.pointerId); } catch (err) { /* not captured */ } };
    plot.addEventListener('pointerup', up); plot.addEventListener('pointercancel', up);
    plot.addEventListener('keydown', (e) => {
      const cur = index < 0 ? apexIndex(peaks.find((p) => p.is_main) || peaks[0]) : index;
      let next = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = e.shiftKey ? jump(cur, 1) : cur + 1;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = e.shiftKey ? jump(cur, -1) : cur - 1;
      else if (e.key === 'PageUp') next = cur + 50;
      else if (e.key === 'PageDown') next = cur - 50;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = n - 1;
      if (next === null) return;
      e.preventDefault(); read(next, 'keyboard');
    });
  }
  function jump(cur, dir) {
    const apexes = peaks.map(apexIndex).sort((a, b) => a - b);
    const next = dir > 0 ? apexes.find((i) => i > cur) : apexes.slice().reverse().find((i) => i < cur);
    return next == null ? cur : next;
  }

  // ---- vertical scale: the zoom factor is interpolated, the axis numbers cross-fade ----
  function setScale(next) {
    if (next === scale) return;
    const from = scale; scale = next;
    const dur = reducedMotion() ? 0 : ms('--t-4');
    if (zoomAnim) zoomAnim.cancel();
    root.classList.add('is-rescaling');
    const finish = () => {
      zoomG.style.transform = scale === 1 ? '' : `scaleY(${scale})`;
      yticks.forEach((el, i) => { el.textContent = String(Math.round(yMax() * i / (yticks.length - 1))); });
      root.classList.remove('is-rescaling');
      if (index >= 0) place();
    };
    if (!dur || !zoomG.animate) { finish(); return; }
    zoomAnim = zoomG.animate([{ transform: `scaleY(${from})` }, { transform: `scaleY(${scale})` }], { duration: dur, easing: easing('--e-standard'), fill: 'both' });
    zoomAnim.onfinish = () => { finish(); zoomAnim.cancel(); zoomAnim = null; };
  }

  return {
    hold, drawOnce, setPen, read, setScale,
    readPeak(rt, source) { const p = peaks.find((x) => x.rt === rt); if (p) read(apexIndex(p), source); },
    readMain(source) { const p = peaks.find((x) => x.is_main) || peaks[0]; read(apexIndex(p), source); },
    onRead(fn) { listeners.read.push(fn); },
    get scale() { return scale; },
    get drawn() { return drawn; }
  };
}

// Start the pen when a third of the plot is on screen. Plays once.
export function drawWhenSeen(root, chrom) {
  if (reducedMotion() || !('IntersectionObserver' in window)) return Promise.resolve();
  chrom.hold();
  return new Promise((done) => {
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      chrom.drawOnce().then(done);
    }, { threshold: 0.3 });
    io.observe(root);
  });
}
