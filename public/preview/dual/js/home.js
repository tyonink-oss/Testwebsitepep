// Home page: the vial stage and its first-load sequence, the test finder, the order sequence, the example chromatogram.
import './site.js';
import { createVial } from './vial.js';
import { createChrom, drawWhenSeen } from './chromatogram.js';
import { ms, reducedMotion, nextFrame } from './motion.js';

const html = document.documentElement;
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const json = (id) => { const el = document.getElementById(id); return el ? JSON.parse(el.textContent) : null; };
const data = json('chrom-data');

// ---------- the stage ----------
const stage = document.querySelector('[data-stage]');
const canvas = stage && stage.querySelector('[data-vial]');
const stripRoot = stage && stage.querySelector('[data-strip] .chrom');
const strip = stripRoot && data ? createChrom(stripRoot, data) : null;

async function runStage() {
  if (!canvas || !canvas.getContext) return;
  const intro = html.classList.contains('dp-intro') && !html.classList.contains('dp-intro-done');
  if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 600))]);
  stage.classList.add('vial-on');
  const css = getComputedStyle(html);
  const vial = createVial(canvas, {
    text: { code: canvas.dataset.code, substance: canvas.dataset.substance, declared: canvas.dataset.declared, lot: canvas.dataset.lot },
    accent: css.getPropertyValue('--accent').trim(), lamp: css.getPropertyValue('--accent-lamp').trim(),
    reduce: reducedMotion(), build: intro ? 0 : 1, resolve: intro ? 0 : 1
  });
  window.__vial = vial;

  const pause = stage.querySelector('[data-vial-pause]');
  if (pause && !reducedMotion()) {
    pause.hidden = false;
    pause.addEventListener('click', () => {
      const next = !vial.paused;
      vial.setPaused(next);
      pause.setAttribute('aria-pressed', String(next));
      pause.textContent = next ? 'Resume' : 'Pause';
    });
  }

  if (!intro) { vial.start(); return; }

  // First load, once per session.
  //   0            the window opens (clip-path, --t-4)
  //   120 .. 820   the outline of the vial rises from the base
  //   700 .. 2300  one pass from cap to base (--t-6, linear); the strip chart is drawn by the same clock
  //   2300         the result and the link arrive at their final values (--t-2)
  if (strip) strip.hold();
  window.clearTimeout(window.__introFailsafe);
  vial.start();
  // on a phone the stage starts below the fold: the sequence waits until a third of it is on screen
  await new Promise((seen) => {
    const io = new IntersectionObserver((entries) => { if (entries.some((x) => x.isIntersecting)) { io.disconnect(); seen(); } }, { threshold: 0.3 });
    io.observe(stage.parentElement);
  });
  await nextFrame();
  html.classList.add('dp-intro-run');
  const tBuild0 = ms('--t-1'), tBuild = ms('--t-4') + ms('--t-2') - 20, tPass0 = tBuild0 + tBuild - ms('--t-1'), tPass = ms('--t-6');
  // scrolling can only speed the pass up: progress is the larger of the clock and the scroll distance
  const y0 = window.scrollY, span = stage.offsetHeight * 0.6;
  const scrolled = () => clamp((window.scrollY - y0) / span);
  const t0 = performance.now();
  let p = 0;
  await new Promise((done) => {
    const tick = (now) => {
      const e = now - t0;
      const pb = clamp((e - tBuild0) / tBuild);
      p = Math.max(p, clamp((e - tPass0) / tPass), scrolled());   // only ever increases
      vial.set({ build: p > 0 ? 1 : 1 - Math.pow(1 - pb, 3), resolve: p });
      if (strip) strip.setPen(p);
      if (p < 1) requestAnimationFrame(tick); else done();
    };
    requestAnimationFrame(tick);
  });
  html.classList.add('dp-intro-result');
  window.setTimeout(() => { html.classList.add('dp-intro-done'); }, ms('--t-2') + ms('--stagger') + 40);
  try { sessionStorage.setItem('dp-intro', '1'); } catch (e) { /* private mode */ }
}
runStage();

// ---------- the example chromatogram ----------
const specimenRoot = document.querySelector('.sheet__trace .chrom');
if (specimenRoot && data) {
  const win = specimenRoot.closest('[data-chrom-window]');
  const chrom = createChrom(specimenRoot, data, { readout: { rt: win.querySelector('[data-read="rt"]'), signal: win.querySelector('[data-read="signal"]') } });
  drawWhenSeen(specimenRoot, chrom).then(() => chrom.readMain('auto'));
}

// ---------- how an order runs: the line fills as the section passes ----------
const steps = document.querySelector('[data-steps]');
if (steps) {
  const items = [...steps.querySelectorAll('.step')];
  const wide = window.matchMedia('(min-width: 900px)');
  let queued = false, reached = 0;
  const update = () => {
    queued = false;
    const r = steps.getBoundingClientRect(), vh = window.innerHeight;
    // the line is drawn once: it follows the scroll forward and never un-draws
    reached = Math.max(reached, wide.matches ? clamp((vh * 0.86 - r.top) / (vh * 0.42)) : clamp((vh * 0.72 - r.top) / r.height));
    const p = reached;
    steps.style.setProperty('--p', p.toFixed(4));
    items.forEach((li, i) => {
      const at = wide.matches ? i / items.length + 0.015 : (li.offsetTop + 12) / r.height;
      li.classList.toggle('is-reached', p >= at);
    });
  };
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };
  window.addEventListener('scroll', queue, { passive: true });
  window.addEventListener('resize', queue);
  update();
}

// ---------- the two other doors: a link to #verify or #track puts the cursor in the field ----------
const focusDoor = () => {
  const door = document.querySelector(`.door${window.location.hash === '#track' ? '#track' : window.location.hash === '#verify' ? '#verify' : '[data-none]'} input`);
  if (door) door.focus({ preventScroll: false });
};
window.addEventListener('hashchange', focusDoor);
if (window.location.hash) window.setTimeout(focusDoor, 0);

// ---------- the finder: suggestions while typing ----------
const finder = document.querySelector('[data-finder]');
const tests = json('finder-data');
if (finder && tests) {
  const input = finder.querySelector('input');
  const list = finder.querySelector('.finder__list');
  const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-–,()+/.]/g, '');
  const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const index = tests.map((t) => ({ t, name: norm(t.n), aka: norm(t.a), cas: norm(t.c) }));
  let active = -1, shown = [];

  const mark = (text, q) => {
    const i = text.toLowerCase().indexOf(q.toLowerCase());
    return i < 0 ? escapeHtml(text) : escapeHtml(text.slice(0, i)) + '<mark>' + escapeHtml(text.slice(i, i + q.length)) + '</mark>' + escapeHtml(text.slice(i + q.length));
  };
  const close = () => { list.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
  const render = () => {
    const raw = input.value.trim(), q = norm(raw);
    if (!q) { close(); return; }
    const hits = index.filter((x) => x.name.includes(q) || x.aka.includes(q) || (x.cas && x.cas.includes(q)));
    hits.sort((a, b) => (a.name.startsWith(q) ? 0 : 1) - (b.name.startsWith(q) ? 0 : 1));
    shown = hits.slice(0, 6).map((x) => x.t);
    active = -1;
    list.innerHTML = shown.length
      ? shown.map((t, i) => `<li role="option" id="finder-opt-${i}" aria-selected="false" data-slug="${t.s}"><span>${mark(t.n, raw)}${t.a ? ` <span>${mark(t.a, raw)}</span>` : ''}</span><span class="tnum">$${t.p.toFixed(2)}</span></li>`).join('')
        + (hits.length > 6 ? `<li class="finder__none small" role="presentation">${hits.length - 6} more: press Enter to see all</li>` : '')
      : '<li class="finder__none small" role="presentation">No analysis with that name or CAS number. A <a href="tests.html?cat=blind-screening">blind screening</a> identifies an unknown sample.</li>';
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };
  const select = (i) => {
    const opts = [...list.querySelectorAll('[role="option"]')];
    opts.forEach((el, j) => el.setAttribute('aria-selected', String(j === i)));
    active = i;
    if (i >= 0) input.setAttribute('aria-activedescendant', opts[i].id); else input.removeAttribute('aria-activedescendant');
  };
  const go = (slug) => { window.location.href = `tests.html#${slug}`; };

  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'false');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Matching analyses');
  input.addEventListener('input', render);
  input.addEventListener('focus', () => { if (input.value.trim()) render(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && shown.length) { e.preventDefault(); if (list.hidden) render(); select((active + 1) % shown.length); }
    else if (e.key === 'ArrowUp' && shown.length) { e.preventDefault(); select((active - 1 + shown.length) % shown.length); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); go(shown[active].s); }
    else if (e.key === 'Escape') close();
  });
  list.addEventListener('pointerdown', (e) => { const li = e.target.closest('[data-slug]'); if (li) { e.preventDefault(); go(li.dataset.slug); } });
  document.addEventListener('pointerdown', (e) => { if (!finder.contains(e.target)) close(); });
}
