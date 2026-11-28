/*
 * The vial. A crimped serum vial drawn from the lathe profile of the current site
 * (PROF, [radius, height]), rendered as flat shapes and clean outlines.
 *
 * vialScene() is pure geometry: it returns a list of flat primitives for one angle.
 * paintScene() draws them on a 2D canvas, sceneToSvg() writes the same list as SVG
 * (used for the static fallback in the HTML and for print).
 * mountVial() adds rotation, drag with inertia, the construction and the scan plane.
 */

export const PROF = [[0, 0], [0.6, 0], [0.66, 0.07], [0.66, 1.5], [0.61, 1.68], [0.36, 1.86], [0.3, 1.92], [0.3, 2.04], [0.41, 2.06], [0.41, 2.28], [0.45, 2.28], [0.45, 2.44], [0, 2.44]];

const TAU = Math.PI * 2;
const TILT = 0.2;            // the camera looks slightly down on the vial
const SIN = Math.sin(TILT), COS = Math.cos(TILT);

export const VIAL_TOP = 2.44;
export const CAKE_TOP = 0.78; // highest point of the lyophilised cake, in profile units
export const SCAN_FROM = 2.62;
export const SCAN_TO = -0.25;

export const SCHEMES = {
  // on the ultramarine field
  field: { line: '#FFFFFF', glass: 'rgba(255,255,255,0.07)', cake: '#FFFFFF', cakeTop: '#C5CBF5', cap: '#E7E24B', capSide: '#CBC52A', ground: '#1526AD', field: '#1B2FCC', text: '#FFFFFF', scan: '#E7E24B' },
  // on white paper
  paper: { line: '#15161B', glass: 'rgba(27,47,204,0.05)', cake: '#1B2FCC', cakeTop: '#7482E6', cap: '#E7E24B', capSide: '#CBC52A', ground: '#ECEDF2', field: '#FFFFFF', text: '#15161B', scan: '#1B2FCC' }
};

// uneven top of the cake, as a function of the angle around the axis
const cakeHeight = (th) => 0.715 + 0.04 * Math.sin(2 * th + 0.6) + 0.022 * Math.sin(3 * th - 1.1) + 0.012 * Math.sin(5 * th + 2);

export function vialScene(o) {
  const w = o.w, h = o.h, a = o.angle || 0, C = o.scheme || SCHEMES.field;
  const S = Math.min(w / 1.9, h / 2.86);
  const cx = w / 2;
  const baseY = h - (h - 2.86 * S) / 2 - 0.26 * S;
  const X = (x) => cx + x * S;
  const Y = (y, z) => baseY - y * S * COS + (z || 0) * S * SIN;
  const P = (x, y, z) => [X(x), Y(y, z)];
  const prims = [];
  const path = (pts, style) => prims.push(Object.assign({ type: 'path', pts }, style));

  // points on a ring from angle p0 to p1 (0 = right, PI/2 = front, PI = left)
  const arc = (r, y, p0, p1, n) => {
    const pts = [];
    n = n || 28;
    for (let i = 0; i <= n; i++) { const p = p0 + (p1 - p0) * i / n; pts.push(P(r * Math.cos(p), y, r * Math.sin(p))); }
    return pts;
  };
  const front = (r, y, n) => arc(r, y, Math.PI, 0, n);          // left to right through the front
  const back = (r, y, n) => arc(r, y, 0, -Math.PI, n);          // right to left through the back

  // ground: a flat disc the vial stands on
  path(arc(0.93, -0.02, 0, TAU, 56), { closed: true, fill: C.ground });

  // scan plane, back half
  const scanR = 0.84;
  if (o.scan != null) path(back(scanR, o.scan, 30), { stroke: C.scan, lw: 2, sa: 0.55 });

  // glass body as one flat tone
  let sil = [];
  for (let i = 2; i <= 7; i++) sil.push(PROF[i]);
  const left = sil.map(([r, y]) => P(-r, y, 0));
  const right = sil.map(([r, y]) => P(r, y, 0)).reverse();
  const outline = [].concat(left.slice().reverse(), [P(-0.6, 0, 0)], front(0.6, 0, 24).slice(1, -1), [P(0.6, 0, 0)], right.slice().reverse());
  // outline runs: neck top left -> down the left side -> base front arc -> up the right side
  path(outline, { fill: C.glass });

  // rings seen through the glass (back halves)
  path(back(0.6, 0), { stroke: C.line, lw: 1, sa: 0.32 });
  path(back(0.66, 1.5), { stroke: C.line, lw: 1, sa: 0.32 });

  // label, back part (seen through the glass)
  const lab = o.label === null ? null : Object.assign({ code: 'SAMPLE-01', y0: 0.99, y1: 1.4, half: 1.5, at: 1.2 }, o.label || {});
  const labR = 0.665;
  const labelRuns = (wantFront) => {
    if (!lab) return [];
    const c = lab.at + a, s0 = c - lab.half, s1 = c + lab.half, runs = [];
    for (let k = -3; k <= 3; k++) {
      const f0 = wantFront ? k * TAU : k * TAU + Math.PI, f1 = f0 + Math.PI;
      const lo = Math.max(s0, f0), hi = Math.min(s1, f1);
      if (hi - lo > 0.02) runs.push([lo, hi]);
    }
    return runs;
  };
  const labelPoly = ([lo, hi]) => {
    const n = Math.max(4, Math.ceil((hi - lo) / 0.12));
    return arc(labR, lab.y1, lo, hi, n).concat(arc(labR, lab.y0, hi, lo, n));
  };
  labelRuns(false).forEach((run) => path(labelPoly(run), { closed: true, stroke: C.line, lw: 1, sa: 0.38 }));

  // the lyophilised cake: top surface, then the side
  const cr = 0.59, cy0 = 0.085, top = [], side = [];
  for (let i = 0; i <= 56; i++) { const p = TAU * i / 56; top.push(P(cr * Math.cos(p), cakeHeight(p - a), cr * Math.sin(p))); }
  for (let i = 0; i <= 28; i++) { const p = Math.PI - Math.PI * i / 28; side.push(P(cr * Math.cos(p), cy0, cr * Math.sin(p))); }
  for (let i = 0; i <= 28; i++) { const p = Math.PI * i / 28; side.push(P(cr * Math.cos(p), cakeHeight(p - a), cr * Math.sin(p))); }
  path(top, { closed: true, fill: C.cakeTop });
  path(side, { closed: true, fill: C.cake });

  // label, front part: opaque paper in the field colour with an outline, the code set on it
  labelRuns(true).forEach((run) => path(labelPoly(run), { closed: true, fill: C.field, stroke: C.line, lw: 1.5 }));
  if (lab) {
    const px = Math.max(13, Math.min(19, S * 0.105));
    const pitch = (px * 0.6) / (labR * S);
    const n = lab.code.length, c = lab.at + a, ym = (lab.y0 + lab.y1) / 2 - 0.045;
    for (let i = 0; i < n; i++) {
      const p = c - (i - (n - 1) / 2) * pitch;
      const pm = ((p % TAU) + TAU) % TAU;
      const sz = Math.sin(pm);
      if (pm > Math.PI || sz < 0.2) continue;
      if (Math.abs(p - c) > lab.half - pitch * 0.9) continue;
      const pt = P(labR * Math.cos(pm), ym, labR * sz);
      prims.push({ type: 'text', ch: lab.code[i], x: pt[0], y: pt[1], sx: sz, sk: -SIN * Math.cos(pm), px, fill: C.text, fa: Math.min(1, (sz - 0.2) * 3) });
    }
  }

  // glass outline and the front creases
  path([].concat(left.slice().reverse(), [P(-0.6, 0, 0)], front(0.6, 0, 24).slice(1, -1), [P(0.6, 0, 0)], right.slice().reverse()), { stroke: C.line, lw: 2 });
  path(front(0.66, 1.5), { stroke: C.line, lw: 1, sa: 0.7 });
  path(front(0.36, 1.86, 16), { stroke: C.line, lw: 1, sa: 0.7 });

  // aluminium crimp seal: opaque, outlined, with pleats that turn with the vial
  const k0 = 2.06, k1 = 2.28, kr = 0.41;
  path([].concat([P(-kr, k1, 0)], front(kr, k0, 20), [P(kr, k1, 0)]), { closed: true, fill: C.field, stroke: C.line, lw: 2 });
  const NP = 18;
  for (let i = 0; i < NP; i++) {
    const p = ((a + i * TAU / NP) % TAU + TAU) % TAU;
    if (p >= Math.PI) continue;
    const z = Math.sin(p);
    if (z < 0.1) continue;
    path([P(kr * Math.cos(p), k0 + 0.012, kr * z), P(kr * Math.cos(p), k0 + 0.085, kr * z)], { stroke: C.line, lw: 1, sa: 0.25 + 0.6 * z });
  }

  // flip-off cap: two flat tones
  const c0 = 2.28, c1 = 2.44, r2 = 0.45;
  path([].concat([P(-r2, c1, 0)], front(r2, c0, 22), [P(r2, c1, 0)]), { closed: true, fill: C.capSide });
  path(arc(r2, c1, 0, TAU, 44), { closed: true, fill: C.cap });

  // scan plane, front half
  if (o.scan != null) path(front(scanR, o.scan, 30), { stroke: C.scan, lw: 2 });

  // construction: everything above this screen line is not built yet
  const build = o.build == null ? 1 : o.build;
  const clipY = build >= 1 ? null : Y(-0.3 + build * 3.1, 0);
  return { prims, clipY, S, w, h };
}

export function paintScene(ctx, scene, dpr) {
  const { prims, clipY, w, h } = scene;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  if (clipY != null) { ctx.beginPath(); ctx.rect(0, clipY, w, h - clipY); ctx.clip(); }
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const p of prims) {
    if (p.type === 'text') {
      ctx.save();
      ctx.globalAlpha = p.fa == null ? 1 : p.fa;
      ctx.translate(p.x, p.y);
      ctx.transform(p.sx, p.sk, 0, 1, 0, 0);
      ctx.font = '500 ' + p.px + 'px "IBM Plex Mono", ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = p.fill;
      ctx.fillText(p.ch, 0, 0);
      ctx.restore();
      continue;
    }
    ctx.beginPath();
    const pts = p.pts;
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    if (p.closed) ctx.closePath();
    if (p.fill) { ctx.globalAlpha = p.fa == null ? 1 : p.fa; ctx.fillStyle = p.fill; ctx.fill(); }
    if (p.stroke) { ctx.globalAlpha = p.sa == null ? 1 : p.sa; ctx.strokeStyle = p.stroke; ctx.lineWidth = p.lw || 1; ctx.stroke(); }
  }
  ctx.restore();
  ctx.globalAlpha = 1;
}

export function sceneToSvg(scene, attrs) {
  const f = (n) => (Math.round(n * 10) / 10).toString();
  let out = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + scene.w + ' ' + scene.h + '" ' + (attrs || '') + '>';
  for (const p of scene.prims) {
    if (p.type === 'text') {
      out += '<text transform="matrix(' + f(p.sx * 100) / 100 + ' ' + f(p.sk * 100) / 100 + ' 0 1 ' + f(p.x) + ' ' + f(p.y) + ')" font-family="IBM Plex Mono, monospace" font-weight="500" font-size="' + f(p.px) + '" text-anchor="middle" dominant-baseline="central" fill="' + p.fill + '"' + (p.fa != null && p.fa < 1 ? ' fill-opacity="' + f(p.fa * 100) / 100 + '"' : '') + '>' + p.ch + '</text>';
      continue;
    }
    const d = 'M' + p.pts.map((q) => f(q[0]) + ' ' + f(q[1])).join('L') + (p.closed ? 'Z' : '');
    out += '<path d="' + d + '" fill="' + (p.fill || 'none') + '"' + (p.fa != null ? ' fill-opacity="' + p.fa + '"' : '') +
      (p.stroke ? ' stroke="' + p.stroke + '" stroke-width="' + (p.lw || 1) + '" stroke-linejoin="round" stroke-linecap="round"' + (p.sa != null ? ' stroke-opacity="' + p.sa + '"' : '') : '') + '/>';
  }
  return out + '</svg>';
}

/*
 * mountVial(canvas, options) -> controller
 * options: scheme ('field' | 'paper'), label ({code} | null), angle (start angle), turn (seconds per turn, 0 = still)
 */
export function mountVial(canvas, opt) {
  opt = opt || {};
  const ctx = canvas.getContext && canvas.getContext('2d');
  if (!ctx) return null;
  const scheme = SCHEMES[opt.scheme || 'field'];
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const idle = opt.turn === 0 ? 0 : TAU / (opt.turn || 24);
  const st = {
    angle: opt.angle == null ? 0.35 : opt.angle, vel: 0, target: reduce ? 0 : idle, paused: false,
    build: 1, scan: null, w: 0, h: 0, dpr: 1, visible: true, running: false, last: 0, drag: null, dirty: true
  };

  const size = () => {
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    st.dpr = Math.min(2, window.devicePixelRatio || 1);
    st.w = r.width; st.h = r.height;
    canvas.width = Math.round(r.width * st.dpr);
    canvas.height = Math.round(r.height * st.dpr);
    st.dirty = true;
  };
  const render = () => {
    if (!st.w) return;
    paintScene(ctx, vialScene({ w: st.w, h: st.h, angle: st.angle, scheme, build: st.build, scan: st.scan, label: opt.label }), st.dpr);
    st.dirty = false;
  };
  const frame = (now) => {
    st.running = false;
    const dt = Math.min(0.05, (now - st.last) / 1000 || 0);
    st.last = now;
    if (!st.drag) {
      // velocity settles on the idle speed (or on zero when paused): about 900 ms after a throw
      const goal = st.paused ? 0 : st.target;
      // a throw settles on the idle speed in about 900 ms; pausing stops in about 320 ms
      st.vel += (goal - st.vel) * Math.min(1, dt * (st.paused ? 11 : 3.4));
      if (Math.abs(st.vel - goal) < 0.003) st.vel = goal;
      st.angle += st.vel * dt;
    }
    if (st.vel !== 0 || st.dirty || st.drag) render();
    if (opt.onFrame) opt.onFrame(now);
    loop();
  };
  const needsFrames = () => st.visible && !document.hidden && (st.vel !== 0 || st.dirty || st.drag || st.busy || (!st.paused && st.target !== 0));
  const loop = () => {
    if (st.running || !needsFrames()) return;
    st.running = true;
    requestAnimationFrame(frame);
  };
  const kick = () => { st.last = performance.now(); loop(); };

  // drag to turn, with inertia
  canvas.addEventListener('pointerdown', (e) => {
    st.drag = { x: e.clientX, t: performance.now(), v: 0 };
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('is-dragging');
    kick();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!st.drag) return;
    const now = performance.now(), dx = e.clientX - st.drag.x, dt = Math.max(8, now - st.drag.t) / 1000;
    const da = -dx / (0.66 * (st.w / 1.9));
    st.angle += da;
    st.drag.v = st.drag.v * 0.6 + (da / dt) * 0.4;
    st.drag.x = e.clientX; st.drag.t = now;
    st.dirty = true;
  });
  const drop = () => {
    if (!st.drag) return;
    st.vel = reduce ? 0 : Math.max(-9, Math.min(9, st.drag.v));
    st.drag = null;
    canvas.classList.remove('is-dragging');
    kick();
  };
  canvas.addEventListener('pointerup', drop);
  canvas.addEventListener('pointercancel', drop);
  canvas.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { st.angle += e.key === 'ArrowLeft' ? 0.2 : -0.2; st.dirty = true; kick(); e.preventDefault(); }
  });

  if ('ResizeObserver' in window) new ResizeObserver(() => { size(); kick(); render(); }).observe(canvas);
  else window.addEventListener('resize', () => { size(); render(); });
  if ('IntersectionObserver' in window) new IntersectionObserver((es) => { st.visible = es[0].isIntersecting; if (st.visible) kick(); }).observe(canvas);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { st.dirty = true; render(); });

  size();
  render();
  kick();

  return {
    set(p) { Object.assign(st, p); st.dirty = true; kick(); },
    busy(v) { st.busy = v; kick(); },
    pause(v) { st.paused = v; kick(); },
    get paused() { return st.paused; },
    get still() { return reduce || idle === 0; },
    render
  };
}
