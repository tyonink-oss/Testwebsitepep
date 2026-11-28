// The signature object: a crimped serum vial, turned from the same lathe profile as before
// (radius, height pairs). Drawn on a 2D canvas as a line illustration with hidden-line depth,
// a paper label that carries the real sample code, a lyophilised cake and the flip-off cap.
// Cost per frame: 12 strokes or fewer, a handful of fills, canvas no larger than its box at DPR 2.

export const PROF = [[0, 0], [0.6, 0], [0.66, 0.07], [0.66, 1.5], [0.61, 1.68], [0.36, 1.86], [0.3, 1.92], [0.3, 2.04], [0.41, 2.06], [0.41, 2.28], [0.45, 2.28], [0.45, 2.44], [0, 2.44]];

const TAU = Math.PI * 2;
const TILT = 0.2;                 // the camera looks slightly down
const CAM = 7;                    // camera distance in vial units
const YMID = 1.2;
const IDLE = TAU / 24;            // one turn in 24 s
const GLASS = '236,239,242';
const LABEL = { from: 0.44, to: 1.2, span: 2.25, r: 0.664 };
const N_MERID = 12;

export function createVial(canvas, options = {}) {
  const ctx = canvas.getContext('2d');
  const text = Object.assign({ code: '', substance: '', declared: '', lot: '' }, options.text);
  const accent = options.accent || '#D43D12';
  const lamp = options.lamp || '#FF7F4D';
  const reduce = !!options.reduce;
  const st = Math.sin(TILT), ct = Math.cos(TILT);
  let W = 0, H = 0, dpr = 1, sc = 1, cx = 0, cy = 0;
  let angle = options.angle ?? -0.55, speed = 0, target = reduce ? 0 : IDLE;
  let build = options.build ?? 1, resolve = options.resolve ?? 1;
  let running = false, visible = true, paused = false, dragging = false, raf = 0, last = 0;
  let lastX = 0, lastT = 0, flick = 0;
  const widths = new Map();

  // ---- projection ----
  const P = (x, y, z) => {
    const yy = y - YMID, y1 = yy * ct + z * st, z1 = -yy * st + z * ct, f = CAM / (CAM + z1);
    return [cx + x * f * sc, cy - y1 * f * sc];
  };
  const onRing = (r, y, th) => P(r * Math.sin(th), y, -r * Math.cos(th));   // th = 0 faces the viewer
  const arc = (r, y, a0, a1, move = true, n = 24) => {
    for (let i = 0; i <= n; i++) {
      const p = onRing(r, y, a0 + (a1 - a0) * i / n);
      if (i === 0 && move) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]);
    }
  };
  const screenY = (y) => P(0, y, 0)[1];

  function size() {
    const box = canvas.getBoundingClientRect();
    W = Math.max(1, box.width); H = Math.max(1, box.height);
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    sc = Math.min(H * 0.88 / 2.62, W * 0.4 / 0.66);
    cx = W * (W < 420 ? 0.62 : 0.5); cy = H / 2 + 0.03 * sc;
  }

  const widthOf = (font, ch) => {
    const key = font + ch;
    if (!widths.has(key)) { ctx.font = font; widths.set(key, ctx.measureText(ch).width); }
    return widths.get(key);
  };

  // text set on the cylinder, glyph by glyph, each with the affine frame of the surface under it
  function labelLine(str, y, sizeWorld, font, startArc) {
    const f = font.replace('|', ' 100px ');
    const k = sizeWorld / 100;
    let s = startArc;
    for (const ch of str) {
      const w = widthOf(f, ch) * k;
      const th = wrap(angle + (s + w / 2) / LABEL.r);
      const facing = Math.cos(th);
      if (facing > 0.06 && ch !== ' ') {
        const p = onRing(LABEL.r, y, th), e = 0.01;
        const px = onRing(LABEL.r, y, th + e), py = onRing(LABEL.r, y + e, th);
        const tx = (px[0] - p[0]) / (e * LABEL.r), ty = (px[1] - p[1]) / (e * LABEL.r);
        const ux = (py[0] - p[0]) / e, uy = (py[1] - p[1]) / e;
        ctx.setTransform(dpr * tx * k, dpr * ty * k, -dpr * ux * k, -dpr * uy * k, dpr * p[0], dpr * p[1]);
        ctx.globalAlpha = Math.min(1, (facing - 0.06) / 0.3);
        ctx.font = f;
        ctx.fillText(ch, -widthOf(f, ch) / 2, 0);
      }
      s += w;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
  }

  const wrap = (a) => { a = (a + Math.PI) % TAU; if (a < 0) a += TAU; return a - Math.PI; };

  // the visible and the hidden part of the label as runs of the label's own arc coordinate
  function labelRuns() {
    const n = 48, front = [], back = [];
    for (let i = 0; i <= n; i++) {
      const u = LABEL.span * i / n, th = wrap(angle + u);
      (Math.cos(th) >= 0 ? front : back).push(th);
    }
    return { front, back };
  }
  function labelPatch(run) {
    if (run.length < 2) return false;
    // keep the run continuous across the -pi / pi seam
    const ths = [run[0]];
    for (let i = 1; i < run.length; i++) { let t = run[i]; while (t - ths[i - 1] > Math.PI) t -= TAU; while (t - ths[i - 1] < -Math.PI) t += TAU; ths.push(t); }
    ctx.beginPath();
    ths.forEach((t, i) => { const p = onRing(LABEL.r, LABEL.to, t); if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); });
    for (let i = ths.length - 1; i >= 0; i--) { const p = onRing(LABEL.r, LABEL.from, ths[i]); ctx.lineTo(p[0], p[1]); }
    ctx.closePath();
    return true;
  }

  function drawGhost() {
    // the outline only: what is there before the pass has read it
    ctx.lineWidth = 1; ctx.strokeStyle = `rgba(${GLASS},0.34)`;
    ctx.beginPath();
    for (const side of [-1, 1]) for (let i = 1; i < PROF.length - 1; i++) {
      const p = P(side * PROF[i][0], PROF[i][1], 0);
      if (i === 1) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]);
    }
    for (const i of [1, 3, 7, 9, 11]) arc(PROF[i][0], PROF[i][1], -Math.PI / 2, Math.PI / 2);
    arc(PROF[11][0], PROF[11][1], Math.PI / 2, Math.PI * 1.5);
    ctx.stroke();
  }

  function drawFull() {
    const half = Math.PI / 2;
    const xl = cx - 0.66 * sc, xr = cx + 0.66 * sc;

    // 1 floor contact
    ctx.lineWidth = 1; ctx.strokeStyle = `rgba(${GLASS},0.16)`;
    ctx.beginPath(); arc(0.92, 0, 0, TAU, true, 48); ctx.stroke();

    // 2 back of the glass: far halves of the rings
    ctx.strokeStyle = `rgba(${GLASS},0.16)`;
    ctx.beginPath();
    for (let i = 1; i <= 7; i++) arc(PROF[i][0], PROF[i][1], half, half * 3);
    ctx.stroke();

    // 3 meridians, far side first, in four depth buckets (one stroke each)
    const buckets = [[], [], [], []];
    for (let j = 0; j < N_MERID; j++) {
      const th = wrap(angle + j * TAU / N_MERID), d = (Math.cos(th) + 1) / 2;
      buckets[Math.min(3, Math.floor(d * 4))].push(th);
    }
    const meridians = (list, alpha) => {
      if (!list.length) return;
      ctx.strokeStyle = `rgba(${GLASS},${alpha})`;
      ctx.beginPath();
      for (const th of list) for (let i = 1; i <= 7; i++) { const p = onRing(PROF[i][0], PROF[i][1], th); if (i === 1) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); }
      ctx.stroke();
    };
    meridians(buckets[0], 0.06); meridians(buckets[1], 0.1);

    // label seen from behind, through the glass
    const runs = labelRuns();
    if (labelPatch(runs.back)) { ctx.fillStyle = 'rgba(240,242,244,0.13)'; ctx.fill(); }

    // 4 the lyophilised cake
    const topR = (phi) => 0.565 + 0.022 * Math.sin(3 * phi + 1) + 0.012 * Math.sin(7 * phi);
    const topY = (phi) => 0.25 + 0.028 * Math.sin(2 * phi + 0.6) + 0.014 * Math.sin(5 * phi + 2);
    const cakeSide = ctx.createLinearGradient(xl, 0, xr, 0);
    cakeSide.addColorStop(0, 'rgba(132,140,148,0.7)'); cakeSide.addColorStop(0.3, 'rgba(232,235,238,0.86)'); cakeSide.addColorStop(0.6, 'rgba(206,211,216,0.8)'); cakeSide.addColorStop(1, 'rgba(110,118,126,0.66)');
    ctx.beginPath(); arc(0.58, 0.035, -half, half, true);
    for (let i = 24; i >= 0; i--) { const th = -half + Math.PI * i / 24, p = onRing(topR(th - angle), topY(th - angle), th); ctx.lineTo(p[0], p[1]); }
    ctx.closePath(); ctx.fillStyle = cakeSide; ctx.fill();
    ctx.beginPath();
    for (let i = 0; i <= 48; i++) { const th = TAU * i / 48, p = onRing(topR(th - angle), topY(th - angle), th); if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); }
    ctx.closePath(); ctx.fillStyle = 'rgba(244,246,247,0.88)'; ctx.fill();
    ctx.beginPath();
    for (let i = 0; i < 30; i++) {
      const rr = 0.5 * Math.sqrt(((i * 73) % 100) / 100), th = angle + i * 2.399, p = onRing(rr, 0.25 + 0.015 * Math.sin(i), th);
      ctx.rect(p[0], p[1], 1.4, 1.4);
    }
    ctx.fillStyle = 'rgba(16,20,24,0.22)'; ctx.fill();

    // 5 body of the glass: a faint fill so the object has volume
    const glass = ctx.createLinearGradient(xl, 0, xr, 0);
    glass.addColorStop(0, `rgba(${GLASS},0.1)`); glass.addColorStop(0.16, `rgba(${GLASS},0.03)`); glass.addColorStop(0.7, `rgba(${GLASS},0.015)`); glass.addColorStop(1, `rgba(${GLASS},0.08)`);
    ctx.beginPath();
    for (let i = 1; i <= 8; i++) { const p = P(-PROF[i][0], PROF[i][1], 0); if (i === 1) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); }
    for (let i = 8; i >= 1; i--) { const p = P(PROF[i][0], PROF[i][1], 0); ctx.lineTo(p[0], p[1]); }
    arc(PROF[1][0], PROF[1][1], half, -half, false);
    ctx.closePath(); ctx.fillStyle = glass; ctx.fill();

    // 6 near side: meridians, then the near halves of the rings
    meridians(buckets[2], 0.18); meridians(buckets[3], 0.3);
    ctx.strokeStyle = `rgba(${GLASS},0.62)`;
    ctx.beginPath();
    for (let i = 1; i <= 7; i++) arc(PROF[i][0], PROF[i][1], -half, half);
    ctx.stroke();

    // 7 the label: paper inside the instrument window
    if (labelPatch(runs.front)) {
      const paper = ctx.createLinearGradient(xl, 0, xr, 0);
      paper.addColorStop(0, '#7f8890'); paper.addColorStop(0.2, '#d3d8dc'); paper.addColorStop(0.45, '#f4f5f6'); paper.addColorStop(0.75, '#cfd4d8'); paper.addColorStop(1, '#767f87');
      ctx.fillStyle = paper; ctx.fill();
      ctx.fillStyle = '#101418';
      labelLine(text.code, 0.94, 0.172, '500|"IBM Plex Mono", monospace', 0.17);
      labelLine(text.substance, 0.745, 0.118, '500|"IBM Plex Sans", sans-serif', 0.17);
      labelLine([text.declared, text.lot].filter(Boolean).join('   '), 0.585, 0.1, '400|"IBM Plex Sans", sans-serif', 0.17);
      // colour bar at the leading edge of the label
      const th0 = wrap(angle + 0.045), th1 = wrap(angle + 0.09);
      if (Math.cos(th0) > 0.05 && Math.cos(th1) > 0.05) {
        ctx.beginPath();
        let p = onRing(LABEL.r, LABEL.to, th0); ctx.moveTo(p[0], p[1]);
        p = onRing(LABEL.r, LABEL.to, th1); ctx.lineTo(p[0], p[1]);
        p = onRing(LABEL.r, LABEL.from, th1); ctx.lineTo(p[0], p[1]);
        p = onRing(LABEL.r, LABEL.from, th0); ctx.lineTo(p[0], p[1]);
        ctx.closePath(); ctx.fillStyle = accent; ctx.globalAlpha = Math.min(1, Math.cos(th0) * 2); ctx.fill(); ctx.globalAlpha = 1;
      }
    }

    // 8 inner wall and silhouette
    ctx.strokeStyle = `rgba(${GLASS},0.3)`;
    ctx.beginPath();
    for (const side of [-1, 1]) {
      const inner = [[0.56, 0.05], [0.62, 0.1], [0.62, 1.49], [0.575, 1.66], [0.33, 1.84], [0.265, 1.92], [0.265, 2.04]];
      inner.forEach(([r, y], i) => { const p = P(side * r, y, 0); if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); });
    }
    ctx.stroke();
    // light on the glass: one glint on each side, fixed to the light and not to the vial
    ctx.lineWidth = 2.2; ctx.strokeStyle = `rgba(${GLASS},0.2)`;
    ctx.beginPath();
    { let p = P(-0.53, 1.4, -0.38); ctx.moveTo(p[0], p[1]); p = P(-0.53, 0.42, -0.38); ctx.lineTo(p[0], p[1]);
      p = P(0.57, 1.36, -0.3); ctx.moveTo(p[0], p[1]); p = P(0.57, 0.9, -0.3); ctx.lineTo(p[0], p[1]); }
    ctx.stroke();
    ctx.lineWidth = 1.4; ctx.strokeStyle = `rgba(${GLASS},0.92)`;
    ctx.beginPath();
    for (const side of [-1, 1]) for (let i = 1; i <= 8; i++) { const p = P(side * PROF[i][0], PROF[i][1], 0); if (i === 1) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); }
    arc(PROF[1][0], PROF[1][1], -half, half);
    ctx.stroke();
    ctx.lineWidth = 1;

    // 9 crimp seal: aluminium, with the ridges that show the rotation
    const alu = ctx.createLinearGradient(cx - 0.41 * sc, 0, cx + 0.41 * sc, 0);
    alu.addColorStop(0, '#59626b'); alu.addColorStop(0.28, '#c9ced3'); alu.addColorStop(0.5, '#eef0f2'); alu.addColorStop(0.74, '#a4acb4'); alu.addColorStop(1, '#4e565e');
    ctx.beginPath(); arc(0.41, 2.06, -half, half); arc(0.41, 2.28, half, -half, false); ctx.closePath();
    ctx.fillStyle = alu; ctx.fill();
    ctx.strokeStyle = 'rgba(16,20,24,0.34)';
    ctx.beginPath();
    for (let j = 0; j < 28; j++) {
      const th = wrap(angle + j * TAU / 28);
      if (Math.cos(th) > 0.08) { let p = onRing(0.41, 2.1, th); ctx.moveTo(p[0], p[1]); p = onRing(0.41, 2.25, th); ctx.lineTo(p[0], p[1]); }
    }
    ctx.stroke();

    // 10 flip-off cap in the accent colour
    const cap = ctx.createLinearGradient(cx - 0.45 * sc, 0, cx + 0.45 * sc, 0);
    cap.addColorStop(0, '#8f2a0b'); cap.addColorStop(0.3, accent); cap.addColorStop(0.55, '#e85a2c'); cap.addColorStop(1, '#8a280b');
    ctx.beginPath(); arc(0.45, 2.28, -half, half); arc(0.45, 2.44, half, -half, false); ctx.closePath();
    ctx.fillStyle = cap; ctx.fill();
    ctx.beginPath(); arc(0.45, 2.44, 0, TAU, true, 48); ctx.closePath(); ctx.fillStyle = '#ee6a3c'; ctx.fill();
    ctx.strokeStyle = 'rgba(16,20,24,0.3)';
    ctx.beginPath(); arc(0.33, 2.44, 0, TAU, true, 40);
    { let p = onRing(0.36, 2.44, angle + 1.1); ctx.moveTo(p[0], p[1]); p = onRing(0.43, 2.44, angle + 1.1); ctx.lineTo(p[0], p[1]); }
    ctx.stroke();
  }

  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    const yPass = screenY(2.62 - 2.85 * resolve);               // the pass descends from the cap
    if (resolve < 1) {
      ctx.save(); ctx.beginPath();
      if (build < 1) ctx.rect(0, screenY(-0.2 + 2.9 * build), W, H); else ctx.rect(0, 0, W, H);
      ctx.clip(); drawGhost(); ctx.restore();
    }
    if (resolve > 0) {
      ctx.save();
      if (resolve < 1) { ctx.beginPath(); ctx.rect(0, 0, W, yPass); ctx.clip(); }
      drawFull();
      ctx.restore();
    }
    if (resolve > 0 && resolve < 1) {
      ctx.strokeStyle = lamp; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(cx - 1.05 * sc, yPass); ctx.lineTo(cx + 1.05 * sc, yPass); ctx.stroke();
    }
  }

  function frame(now) {
    raf = 0;
    const dt = Math.min(0.05, (now - last) / 1000 || 0); last = now;
    if (!dragging) {
      const goal = paused ? 0 : target;
      speed += (goal - speed) * (1 - Math.exp(-dt / 0.3));     // settles to idle in about 0.9 s
      angle += speed * dt;
    }
    draw();
    const moving = Math.abs(speed) > 0.002 || dragging || (!paused && target !== 0);
    if (running && visible && !document.hidden && moving) raf = requestAnimationFrame(frame);
  }
  function kick() { if (!raf && running) { last = performance.now(); raf = requestAnimationFrame(frame); } }

  // ---- drag to turn, with inertia ----
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    dragging = true; lastX = e.clientX; lastT = performance.now(); flick = 0; speed = 0;
    canvas.setPointerCapture(e.pointerId); canvas.classList.add('is-dragging'); kick();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const now = performance.now(), dx = e.clientX - lastX, d = dx / (0.66 * sc);
    angle += d; flick = d / Math.max(0.008, (now - lastT) / 1000);
    lastX = e.clientX; lastT = now;
    if (!raf) draw();
  });
  const release = (e) => {
    if (!dragging) return;
    dragging = false; canvas.classList.remove('is-dragging');
    try { canvas.releasePointerCapture(e.pointerId); } catch (err) { /* already released */ }
    speed = performance.now() - lastT < 120 ? Math.max(-6, Math.min(6, flick)) : 0;
    kick();
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);

  const ro = new ResizeObserver(() => { size(); draw(); });
  ro.observe(canvas);
  const io = new IntersectionObserver((entries) => { visible = entries[0].isIntersecting; if (visible) kick(); });
  io.observe(canvas);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(); });

  size(); draw();

  return {
    start() { running = true; kick(); },
    stop() { running = false; },
    redraw() { size(); draw(); },
    set(values) { if (values.build != null) build = values.build; if (values.resolve != null) resolve = values.resolve; if (values.angle != null) angle = values.angle; if (!raf) draw(); },
    setPaused(p) { paused = p; kick(); },
    get paused() { return paused; },
    get strokes() { return 12; }
  };
}
