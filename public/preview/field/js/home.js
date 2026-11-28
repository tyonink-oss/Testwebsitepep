/*
 * Home page.
 *  1. The vial: constructed base to cap, then one scan pass whose result is drawn as the
 *     strip chart next to it (same progress value drives the plane and the pen).
 *  2. "How an order runs": a line that fills with scroll; each station plays its artefact once.
 *  3. The example certificate: the interactive chromatogram.
 */
import { mountVial, SCAN_FROM, SCAN_TO } from './vial.js';
import { chartSvg } from './chart-core.js';
import { mountChart } from './chart.js';

const $ = (s, r) => (r || document).querySelector(s);
const root = document.documentElement;
const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const intro = root.classList.contains('intro');
const data = JSON.parse($('#chrom-data').textContent);

/* ---------- 1. vial and scan ---------- */
const specimen = $('[data-specimen]');
const canvas = $('[data-vial]');
const stripEl = $('[data-strip]');

// the strip chart is redrawn at its real pixel size
const drawStrip = () => {
  const w = Math.round(stripEl.clientWidth);
  if (!w || +stripEl.dataset.w === w) return;
  stripEl.dataset.w = w;
  const h = w < 260 ? 132 : Math.round(Math.min(230, w * 0.72));
  const label = stripEl.querySelector('svg').getAttribute('aria-label');
  stripEl.innerHTML = chartSvg(data, { w, h, variant: 'strip', id: 'strip', label });
};
drawStrip();
if ('ResizeObserver' in window) new ResizeObserver(drawStrip).observe(stripEl);

const vial = canvas && mountVial(canvas, { scheme: 'field', turn: 24 });
if (vial) {
  canvas.parentNode.classList.add('is-live');
  const pause = $('[data-vial-pause]');
  if (pause && !vial.still) {
    pause.hidden = false;
    pause.addEventListener('click', () => {
      const p = !vial.paused;
      vial.pause(p);
      pause.setAttribute('aria-pressed', String(p));
      pause.textContent = p ? 'Turn' : 'Pause';
      pause.setAttribute('aria-label', p ? 'Let the vial turn again' : 'Pause the turning vial');
    });
  }

  if (intro) {
    // 120-820 ms construction, 700-2300 ms one scan pass (linear: it is a time base)
    const T0 = performance.now(), BUILD = [120, 820], SCAN = [700, 2300];
    const first = $('[data-first]');
    let done = false;
    vial.set({ build: 0 });
    vial.busy(true);
    const tick = () => {
      if (done) return;
      const t = performance.now() - T0;
      const b = Math.max(0, Math.min(1, (t - BUILD[0]) / (BUILD[1] - BUILD[0])));
      const clock = Math.max(0, Math.min(1, (t - SCAN[0]) / (SCAN[1] - SCAN[0])));
      // scrolling can only speed the scan up: progress is the larger of clock and scroll, and never decreases
      const scrolled = Math.max(0, Math.min(1, window.scrollY / (first.offsetHeight * 0.6)));
      const p = Math.max(clock, t > BUILD[0] ? scrolled : 0);
      const eased = 1 - Math.pow(1 - b, 3);
      vial.set({ build: p > 0 ? 1 : eased, scan: p > 0 && p < 1 ? SCAN_FROM + (SCAN_TO - SCAN_FROM) * p : null });
      stripEl.style.setProperty('--pen', p.toFixed(4));
      if (p >= 1) {
        done = true;
        vial.busy(false);
        stripEl.classList.add('is-read');
        specimen.classList.add('is-read');
        stripEl.style.removeProperty('--pen');
        root.classList.remove('intro');
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
} else if (intro) {
  root.classList.remove('intro');
}

/* ---------- 2. the sequence ---------- */
const seq = $('[data-seq]');
if (seq) {
  const steps = Array.from(seq.querySelectorAll('.seq-step'));
  const marks = steps.map((s) => s.querySelector('.seq-n'));
  const stepCanvas = $('[data-vial-step]');
  const stepVial = stepCanvas && mountVial(stepCanvas, { scheme: 'paper', turn: 0, angle: 0.37, label: { code: 'ORD-XXXXX-1', half: 1.62 } });
  if (stepVial) stepCanvas.parentNode.classList.add('is-live');

  if (!reduce) {
    const fill = document.createElement('span');
    fill.className = 'seq-fill';
    fill.setAttribute('aria-hidden', 'true');
    seq.appendChild(fill);
    seq.classList.add('is-armed');
    if (stepVial) stepVial.set({ angle: -1.25 });
    let vertical = false, span = 1, last = -1, raf = 0;

    const measure = () => {
      const a = marks[0].getBoundingClientRect(), b = marks[marks.length - 1].getBoundingClientRect(), s = seq.getBoundingClientRect();
      vertical = Math.abs(b.left - a.left) < 4;
      if (vertical) { span = b.top - a.top; fill.style.cssText = 'top:' + (a.top - s.top + 16) + 'px;height:' + span + 'px'; }
      else { span = b.left - a.left; fill.style.cssText = 'top:' + (a.top - s.top + 15) + 'px;width:' + span + 'px'; }
    };
    const turnVial = () => {
      if (!stepVial) return;
      const t0 = performance.now(), from = -1.25, to = 0.37;
      stepVial.busy(true);
      const step = (now) => {
        const k = Math.min(1, (now - t0) / 600), e = 1 - Math.pow(1 - k, 3);
        stepVial.set({ angle: from + (to - from) * e });
        if (k < 1) requestAnimationFrame(step); else stepVial.busy(false);
      };
      requestAnimationFrame(step);
    };
    const update = () => {
      raf = 0;
      const vh = window.innerHeight, a = marks[0].getBoundingClientRect();
      // the line fills while the sequence crosses the middle of the viewport
      let p;
      if (vertical) p = (vh * 0.62 - a.top) / span;
      else p = (vh * 0.86 - a.top) / (vh * 0.42);
      p = Math.max(0, Math.min(1, p));
      const skipped = last >= 0 && p - last > 0.6;        // scrolled past quickly: no replay
      seq.classList.toggle('is-skipped', skipped);
      seq.style.setProperty('--p', p.toFixed(4));
      steps.forEach((s, i) => {
        const on = p >= (i / (steps.length - 1)) * 0.985 && (p > 0 || a.top < vh * 0.86);
        if (on && !s.classList.contains('is-on')) {
          s.classList.add('is-on');
          if (i === 1) { if (skipped) stepVial && stepVial.set({ angle: 0.37 }); else turnVial(); }
        }
      });
      last = p;
      if (p >= 1) { window.removeEventListener('scroll', onScroll); }
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    measure();
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', () => { measure(); onScroll(); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { measure(); onScroll(); });
  }
}

/* ---------- 3. the example certificate ---------- */
const chartEl = $('[data-chart]');
if (chartEl) mountChart(chartEl, data, { id: 'mini-cert' });
