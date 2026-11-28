import './site.js';
import { createVial } from './vial.js';
import { createChromatogram } from './chart.js';
import { reduce, ms, clamp, easeEnter } from './motion.js';

const data = JSON.parse(document.getElementById('chrom-data').textContent);
const html = document.documentElement;

/* ---- 1. the hood: vial, one measurement pass, the trace it produces ---- */
const hood = document.querySelector('[data-hood]');
if (hood) {
  const stage = hood.querySelector('.vial-stage'), canvas = hood.querySelector('canvas');
  const intro = html.classList.contains('intro') && !reduce;
  const strip = createChromatogram(hood.querySelector('.chrom-plot'), data, { compact: true, interactive: false, autoplay: false, reduce: !intro });
  const vial = createVial(canvas, { label: { brand: canvas.dataset.brand, kind: canvas.dataset.kind, code: canvas.dataset.code, line: canvas.dataset.line }, reduce, settle: ms('--t-5') / 3000 });
  if (vial) stage.classList.add('is-live');

  const finish = () => {
    hood.classList.add('is-done'); strip.setProgress(1);
    if (vial) { vial.setBuild(1); vial.setScan(null); }
    try { sessionStorage.setItem('dp-intro', '1'); } catch (e) { /* ignore */ }
  };

  if (!intro || !vial) finish();
  else {
    // 0 ms text is painted · 120-1020 ms the vial is drawn base to cap · 720-2320 ms one pass, the pen in step.
    // The clock starts when the vial is in view: at load on a wide screen, on arrival on a phone.
    const hero = document.querySelector('.hero'), BUILD0 = ms('--t-1'), BUILD = ms('--t-5'), PASS0 = ms('--t-4') + ms('--t-2'), PASS = ms('--t-6');
    const atLoad = stage.getBoundingClientRect().top < window.innerHeight * 0.65;
    let p = 0, t0 = 0;
    vial.setBuild(0);
    if (!atLoad) hood.classList.add('is-waiting');
    const frame = (now) => {
      const t = now - t0;
      vial.setBuild(easeEnter(clamp((t - BUILD0) / BUILD)));
      const byScroll = atLoad && t > BUILD0 ? clamp(window.scrollY / (hero.offsetHeight * 0.6)) : 0;   // scrolling can only speed it up
      p = Math.max(p, clamp((t - PASS0) / PASS), byScroll);
      strip.setProgress(p);
      vial.setScan(p > 0 && p < 1 ? p : null);
      if (p >= 1) { hood.classList.remove('is-waiting'); finish(); } else requestAnimationFrame(frame);
    };
    const start = () => { t0 = performance.now(); requestAnimationFrame(frame); };
    if (atLoad || !('IntersectionObserver' in window)) start();
    else { const io = new IntersectionObserver((es) => { if (es[0].isIntersecting) { io.disconnect(); start(); } }, { threshold: 0.4 }); io.observe(stage); }
  }

  const toggle = hood.querySelector('[data-vial-toggle]');
  if (toggle && vial) {
    if (reduce) toggle.hidden = true;
    toggle.addEventListener('click', () => {
      const pause = !vial.paused;
      vial.setPaused(pause);
      toggle.setAttribute('aria-pressed', String(pause));
      toggle.lastChild.textContent = pause ? 'Turn' : 'Pause';
    });
  }
}

/* ---- 2. how an order runs: the line fills as it crosses the screen, once ---- */
const run = document.querySelector('.run');
if (run && !reduce) {
  const states = [...run.querySelectorAll('.states li')], steps = [...run.children];
  if (run.getBoundingClientRect().top > window.innerHeight * 0.9) {
    let p = 0, queued = false;
    run.style.setProperty('--p', '0');
    states.forEach((s) => s.classList.remove('on')); steps.forEach((s) => s.classList.add('wait'));
    const apply = () => {
      queued = false;
      const r = run.getBoundingClientRect(), vh = window.innerHeight, across = r.width > 900;
      const v = r.bottom < 0 ? 1 : across ? clamp((vh * 0.86 - r.top) / (vh * 0.42)) : clamp((vh * 0.72 - r.top) / r.height);
      if (v <= p) return;
      p = v; run.style.setProperty('--p', p.toFixed(4));
      for (const s of states) {
        const b = s.getBoundingClientRect(), at = across ? (b.left - r.left) / r.width : (b.top - r.top) / r.height;
        if (p >= at - 0.004 && !s.classList.contains('on')) { s.classList.add('on'); s.closest('.run > li').classList.remove('wait'); }
      }
      if (p >= 1) { window.removeEventListener('scroll', onScroll); steps.forEach((s) => s.classList.remove('wait')); }
    };
    const onScroll = () => { if (!queued) { queued = true; requestAnimationFrame(apply); } };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    apply();
  }
}

/* ---- 3. the specimen certificate: its chromatogram can be read ---- */
for (const box of document.querySelectorAll('[data-chrom]')) {
  const q = (s) => box.querySelector(s);
  const chart = createChromatogram(q('.chrom-plot'), data, { reduce, readout: { rt: q('[data-read="rt"]'), sig: q('[data-read="sig"]'), peak: q('[data-read="peak"]') } });
  const buttons = [...box.querySelectorAll('.seg button')];
  buttons.forEach((b) => b.addEventListener('click', () => {
    buttons.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    chart.setZoom(+b.dataset.zoom);
  }));
}
