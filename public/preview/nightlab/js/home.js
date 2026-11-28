// Home. The first-load sequence (lights come up on the vial, a slit of light crosses it once while the
// pen draws the chromatogram beneath, the result arrives), the test finder, the order sequence and the
// example certificate's chart.

import { $, $$ } from './site.js';
import { createChart } from './chart.js';
import { createVial } from './vial.js';
import { token, ease, reducedMotion } from './motion.js';

const read = (id) => { const n = document.getElementById(id); return n ? JSON.parse(n.textContent) : null; };
const data = read('chrom-data'), index = read('tests-index') || [], label = read('vial-label');
const root = document.documentElement;
const money = (n) => '$' + n.toFixed(2);
const NNBSP = ' ';

// ---- hero: vial, light slit and strip chart ---------------------------------------------------------
(function hero() {
  const box = $('.vial'), canvas = $('[data-vial]'), stripEl = $('[data-strip]'), result = $('[data-result]'), pauseBtn = $('[data-vial-pause]');
  if (!box || !data) return;
  const rest = root.classList.contains('intro-done') || reducedMotion();
  const strip = createChart(stripEl, data, { strip: true, progress: rest ? 1 : 0 });

  const lamp = getComputedStyle(root).getPropertyValue('--lamp').trim();
  let vial = null;
  box.classList.add('is-live');
  try { vial = createVial(canvas, { label, lamp, yaw: rest ? 2.3 : 2.95, onLost: () => { box.classList.remove('is-live'); box.classList.add('is-still'); } }); } catch (e) { vial = null; }
  if (!vial) { box.classList.remove('is-live'); box.classList.add('is-still'); }
  else if (document.fonts && document.fonts.load) {
    // the label is set in the site's own faces; redraw it once they are in
    Promise.all([document.fonts.load('500 150px "Plex Mono"'), document.fonts.load('500 76px "Plex Sans"')]).then(() => vial.setLabel(label));
  }

  if (vial && pauseBtn) {
    pauseBtn.hidden = false;
    pauseBtn.addEventListener('click', () => {
      const p = !vial.paused; vial.pause(p);
      pauseBtn.setAttribute('aria-pressed', String(p)); pauseBtn.textContent = p ? 'Resume rotation' : 'Pause rotation';
    });
    if (reducedMotion()) pauseBtn.hidden = true;
  }

  const done = () => {
    result.classList.add('is-in');
    try { sessionStorage.setItem('intro', '1'); } catch (e) {}
  };
  if (rest) { if (vial) vial.set({ rim: 1, key: 1, beamI: 0 }); result.classList.add('is-in'); return; }

  // Timeline in ms from first frame. Lights: interface curve. Slit and pen: linear, they are a time base.
  const tLight = token('--t-4'), tPass = token('--t-6'), enter = ease('--e-enter');
  // rim lights start after one short beat, the key light one panel-time in, the pass when the rim is fully up
  const T = { rim: token('--t-1'), key: token('--t-3'), pass: token('--t-1') + tLight + token('--stagger') };
  const span = (now, from, dur) => Math.max(0, Math.min(1, (now - from) / dur));
  const beamWorld = (p) => {
    const c = canvas.getBoundingClientRect(), s = stripEl.getBoundingClientRect();
    return vial.worldX(s.left + strip.penX(p) - (c.left + c.width / 2));
  };
  if (vial) vial.set({ rim: 0, key: 0, beamI: 0 });
  let t0 = 0;
  const step = (now) => {
    if (!t0) t0 = now;
    const t = now - t0, p = span(t, T.pass, tPass);
    strip.setProgress(p);
    if (vial) {
      const edge = Math.min(1, p / 0.05, (1 - p) / 0.05);
      vial.set({ rim: enter(span(t, T.rim, tLight)), key: enter(span(t, T.key, tLight)), beamX: beamWorld(p), beamI: p > 0 && p < 1 ? Math.max(0, edge) : 0 });
    }
    if (p < 1) requestAnimationFrame(step); else done();
  };
  requestAnimationFrame(step);
})();

// ---- finder: suggestions while typing; Enter without a choice goes to the filtered catalog ------------
(function finder() {
  const form = $('[data-find]'); if (!form) return;
  const input = $('input', form), list = $('.find__list', form);
  let sel = -1, items = [];
  const norm = (s) => s.toLowerCase().replace(/[\s\-+,()./:]/g, '');
  const hay = index.map((t) => ({ t, h: norm(t.n) + ' ' + norm(t.a) + ' ' + norm(t.c) + ' ' + norm(t.s), start: norm(t.n) }));
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); sel = -1; };
  const paint = () => { $$('li[role="option"]', list).forEach((li, i) => li.setAttribute('aria-selected', String(i === sel))); if (sel >= 0) input.setAttribute('aria-activedescendant', 'find-o' + sel); else input.removeAttribute('aria-activedescendant'); };
  const render = () => {
    const q = norm(input.value);
    if (q.length < 2) { close(); return; }
    items = hay.filter((x) => x.h.includes(q)).sort((a, b) => (b.start.startsWith(q) - a.start.startsWith(q))).slice(0, 6).map((x) => x.t);
    list.textContent = '';
    if (!items.length) {
      const li = document.createElement('li'); li.className = 'find__none';
      li.innerHTML = 'No analysis matches. If the content is unknown, a <a href="tests.html?cat=blind-screening">blind screening</a> identifies it first.';
      list.appendChild(li);
    }
    items.forEach((t, i) => {
      const li = document.createElement('li'); li.id = 'find-o' + i; li.setAttribute('role', 'option');
      const a = document.createElement('a'); a.href = 'tests.html#' + t.s; a.tabIndex = -1;
      const name = document.createElement('span'); name.textContent = t.n;
      if (t.a) { const sm = document.createElement('small'); sm.textContent = t.a; name.appendChild(sm); }
      const price = document.createElement('span'); price.className = 'num'; price.textContent = money(t.p);
      a.append(name, price); li.appendChild(a); list.appendChild(li);
    });
    sel = -1; list.hidden = false; input.setAttribute('aria-expanded', 'true'); paint();
  };
  input.addEventListener('input', render);
  input.addEventListener('focus', () => { if (input.value) render(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { close(); return; }
    if (list.hidden || !items.length) return;
    if (e.key === 'ArrowDown') { sel = (sel + 1) % items.length; paint(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = (sel - 1 + items.length) % items.length; paint(); e.preventDefault(); }
    else if (e.key === 'Enter' && sel >= 0) { e.preventDefault(); location.href = 'tests.html#' + items[sel].s; }
  });
  document.addEventListener('pointerdown', (e) => { if (!form.contains(e.target)) close(); });
  form.addEventListener('focusout', (e) => { if (!form.contains(e.relatedTarget)) setTimeout(() => { if (!form.contains(document.activeElement)) close(); }, 0); });
})();

// ---- how an order runs: the line fills with scroll, each station switches on as the line reaches it ----
(function sequence() {
  const seq = $('[data-seq]'); if (!seq) return;
  const steps = $$('.seq__step', seq);
  let queued = false, best = 0;
  const update = () => {
    queued = false;
    const r = seq.getBoundingClientRect(), vh = window.innerHeight;
    const vertical = getComputedStyle(seq).gridTemplateColumns.split(' ').length < 2;
    const p = vertical ? (vh * 0.7 - r.top) / r.height : (vh * 0.88 - r.top) / (vh * 0.42);
    const c = best = Math.max(best, Math.min(1, p));       // the line only ever grows: scrolling back does not undo it
    seq.style.setProperty('--p', c.toFixed(4));
    steps.forEach((s, i) => {
      const at = vertical ? (s.offsetTop + 10) / seq.offsetHeight : i / steps.length;
      s.classList.toggle('is-on', c >= at + 0.004 || c >= 1);
    });
  };
  const onScroll = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
  update();
})();

// ---- the example certificate: chart with reading cursor and scale switch ------------------------------
(function specimen() {
  const fig = $('[data-chart]'); if (!fig || !data) return;
  const plot = $('[data-plot]', fig), out = { t: $('[data-r="t"]', fig), v: $('[data-r="v"]', fig), p: $('[data-r="p"]', fig) };
  const chart = createChart(plot, data, {
    progress: reducedMotion() ? 1 : 0,
    onRead({ t, v, peak }) {
      out.t.textContent = t.toFixed(2) + NNBSP + 'min';
      out.v.textContent = v.toFixed(1) + NNBSP + 'mAU';
      out.p.textContent = peak.name + ' ';
      const sm = document.createElement('small'); sm.textContent = peak.area_pct.toFixed(2) + NNBSP + '% area'; out.p.appendChild(sm);
      plot.setAttribute('aria-valuenow', t.toFixed(2));
      plot.setAttribute('aria-valuetext', `${t.toFixed(2)} minutes, ${v.toFixed(1)} mAU, nearest peak ${peak.name} ${peak.area_pct.toFixed(2)} % area`);
    },
    onDrawn() { chart.toPeak(chart.mainPeak); },
  });
  $$('[data-zoom]', fig).forEach((b) => b.addEventListener('click', () => {
    $$('[data-zoom]', fig).forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
    chart.setZoom(+b.dataset.zoom);
  }));
  if (reducedMotion() || !('IntersectionObserver' in window)) { chart.setProgress(1); chart.toPeak(chart.mainPeak); return; }
  const io = new IntersectionObserver((es) => { if (es[0].isIntersecting) { io.disconnect(); chart.play(); } }, { threshold: 0.3 });
  io.observe(plot);
  window.addEventListener('beforeprint', () => chart.setProgress(1));
})();
