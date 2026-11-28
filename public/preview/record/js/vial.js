// The vial: a crimped serum vial drawn on a 2D canvas from the lathe profile of the
// original site (PROF, unchanged). Hidden-line drawing with a paper label that carries
// the real sample code of the record. One continuous motion: a slow turn. Drag to turn it.

export const PROF = [[0, 0], [0.6, 0], [0.66, 0.07], [0.66, 1.5], [0.61, 1.68], [0.36, 1.86], [0.3, 1.92], [0.3, 2.04], [0.41, 2.06], [0.41, 2.28], [0.45, 2.28], [0.45, 2.44], [0, 2.44]];

const TAU = Math.PI * 2;
const TILT = 0.2;                       // camera looks slightly down
const COS_T = Math.cos(TILT), SIN_T = Math.sin(TILT);
const BODY_R = 0.66, TOP = 2.44;
const IDLE = TAU / 24;                  // one turn in 24 s
const LABEL = { y0: 0.4, y1: 1.24, span: 4.05 };   // 232 degrees of the body
const CAKE = { r: 0.6, y0: 0.035, y1: 0.27 };

// profile with small fillets at the corners, so glass reads as glass
function filleted(profile, d) {
  const out = [];
  for (let i = 1; i < profile.length - 1; i++) {
    const p = profile[i], a = profile[i - 1], b = profile[i + 1];
    if (i === 1 || i === profile.length - 2) { out.push(p); continue; }
    const la = Math.hypot(p[0] - a[0], p[1] - a[1]), lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
    const da = Math.min(d, la / 2) / la, db = Math.min(d, lb / 2) / lb;
    const p0 = [p[0] + (a[0] - p[0]) * da, p[1] + (a[1] - p[1]) * da];
    const p1 = [p[0] + (b[0] - p[0]) * db, p[1] + (b[1] - p[1]) * db];
    for (let k = 0; k <= 4; k++) {
      const t = k / 4, u = 1 - t;
      out.push([u * u * p0[0] + 2 * u * t * p[0] + t * t * p1[0], u * u * p0[1] + 2 * u * t * p[1] + t * t * p1[1]]);
    }
  }
  return out;
}
const SIL = filleted(PROF, 0.035);
const GLASS = SIL.filter((p) => p[1] <= 2.045);          // glass ends under the crimp

// fixed, deterministic texture of the freeze-dried cake (not data, not random per load)
const CRACKS = [0.3, 1.5, 2.55, 3.9, 5.1].map((a, i) => [[0.07, a], [0.24, a + 0.16 - 0.07 * i], [0.4, a - 0.08 + 0.03 * i], [0.55, a + 0.1]]);
const SPECKS = Array.from({ length: 46 }, (_, i) => [0.56 * Math.sqrt(((i * 73) % 100) / 100), i * 2.399]);

export function createVial(canvas, { label = {}, reduce = false, settle = 0.3 } = {}) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const cs = getComputedStyle(canvas);
  const v = (n, f) => cs.getPropertyValue(n).trim() || f;
  const C = { line: v('--hood-ink', '#E9EEF3'), accent: v('--hood-accent', '#8FA8FF'), hood: v('--hood', '#101820'), paper: '#EEF1F4', ink: '#0E1318' };

  let W = 0, H = 0, s = 1, cx = 0, baseY = 0, K = 1;
  let rot = -0.75, omega = 0, target = reduce ? 0 : IDLE;
  let build = 1, scan = null, paused = false, visible = true, raf = 0, last = 0, drag = null, tex = null;
  if (reduce) rot = -0.08;

  const X = (r, th) => cx + r * s * Math.sin(th);
  const Yc = (y) => baseY - y * s * COS_T;
  const Yp = (y, r, th) => Yc(y) + r * s * SIN_T * Math.cos(th);

  function size() {
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    W = r.width; H = r.height;
    let k = Math.min(2, window.devicePixelRatio || 1);
    if (W * H * k * k > 1.2e6) k = Math.sqrt(1.2e6 / (W * H));       // backing store never above 1.2 MP
    canvas.width = Math.round(W * k); canvas.height = Math.round(H * k);
    ctx.setTransform(k, 0, 0, k, 0, 0); K = k;
    const projH = TOP * COS_T + (0.45 + 0.6) * SIN_T;
    s = Math.min((H - 40) / projH, (W - 36) / (2 * 0.72), 178);
    cx = W / 2;
    baseY = H / 2 + (TOP * COS_T * s) / 2 + ((0.6 - 0.45) * SIN_T * s) / 2;
  }

  // the label artwork: every string comes from the record. The text block sits on the
  // middle of the label, so it faces the viewer when the label does.
  function makeLabel() {
    const c = document.createElement('canvas'); c.width = 928; c.height = 292;
    const g = c.getContext('2d');
    g.fillStyle = C.paper; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = C.ink; g.textBaseline = 'alphabetic';
    const x0 = 272, x1 = 664, edge = 40;
    g.font = '600 28px "IBM Plex Sans", Arial, sans-serif';
    const wm = label.brand || '';
    g.fillText(wm, x0, 60);
    g.fillStyle = '#0B2FB3'; g.fillRect(x0 + g.measureText(wm).width + 5, 60 - 19, 11, 19); g.fillStyle = C.ink;
    g.font = '400 24px "IBM Plex Sans", Arial, sans-serif';
    g.fillText(label.kind || '', 708, 60);
    g.fillRect(edge, 84, c.width - 2 * edge, 3);
    g.font = '500 62px "IBM Plex Mono", monospace';
    g.fillText(label.code || '', x0 - 3, 168);
    g.font = '400 30px "IBM Plex Sans", Arial, sans-serif';
    g.fillText(label.line || '', x0, 226);
    g.fillRect(edge, 256, c.width - 2 * edge, 1.5);
    tex = c;
  }

  function halfRing(y, r, front) {
    const rx = r * s, ry = r * s * SIN_T;
    ctx.moveTo(cx + (front ? rx : -rx), Yc(y));
    ctx.ellipse(cx, Yc(y), rx, ry, 0, front ? 0 : Math.PI, front ? Math.PI : TAU);
  }
  // visible side of a solid band between two heights
  function band(y0, y1, r0, r1 = r0) {
    ctx.beginPath();
    ctx.moveTo(cx - r0 * s, Yc(y0));
    ctx.ellipse(cx, Yc(y0), r0 * s, r0 * s * SIN_T, 0, Math.PI, 0, true);
    ctx.lineTo(cx + r1 * s, Yc(y1));
    ctx.ellipse(cx, Yc(y1), r1 * s, r1 * s * SIN_T, 0, 0, Math.PI, false);
    ctx.closePath();
  }
  function disc(y, r) { ctx.beginPath(); ctx.ellipse(cx, Yc(y), r * s, r * s * SIN_T, 0, 0, TAU); }

  function draw() {
    if (!W) return;
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    if (build < 1) {                                  // construction: base to cap
      const full = TOP * COS_T * s + 80, top = baseY + 40 - build * full;
      ctx.beginPath(); ctx.rect(0, top, W, H - top); ctx.clip();
    }
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';

    // 1 far side of the glass (hidden lines)
    ctx.beginPath();
    halfRing(0.07, 0.66, false); halfRing(1.5, 0.66, false); halfRing(1.86, 0.36, false);
    ctx.strokeStyle = C.line; ctx.globalAlpha = 0.2; ctx.lineWidth = 1; ctx.stroke();

    // 2 label where it is on the far side, seen through the glass
    const lr = BODY_R - 0.012, N = 58, dth = LABEL.span / N, th0 = rot - LABEL.span / 2;
    const ly0 = Yc(LABEL.y1), lh = Yc(LABEL.y0) - Yc(LABEL.y1);
    ctx.beginPath();
    for (let i = 0; i < N; i++) {
      const a = th0 + i * dth, m = a + dth / 2;
      if (Math.cos(m) >= 0) continue;
      const x1 = X(lr, a), x2 = X(lr, a + dth), off = lr * s * SIN_T * Math.cos(m);
      ctx.rect(Math.min(x1, x2), ly0 + off, Math.abs(x2 - x1) + 0.5, lh);
    }
    ctx.fillStyle = C.paper; ctx.globalAlpha = 0.13; ctx.fill();

    // 3 freeze-dried cake at the bottom
    band(CAKE.y0, CAKE.y1, CAKE.r); ctx.fillStyle = C.line; ctx.globalAlpha = 0.1; ctx.fill();
    disc(CAKE.y1, CAKE.r); ctx.globalAlpha = 0.17; ctx.fill();
    ctx.globalAlpha = 0.45; ctx.lineWidth = 1; ctx.stroke();
    ctx.beginPath();
    for (const c of CRACKS) c.forEach((p, i) => { const x = X(p[0], p[1] + rot), y = Yp(CAKE.y1, p[0], p[1] + rot); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.globalAlpha = 0.4; ctx.stroke();
    ctx.beginPath();
    for (const p of SPECKS) ctx.rect(X(p[0], p[1] + rot) - 0.7, Yp(CAKE.y1, p[0], p[1] + rot) - 0.7, 1.4, 1.4);
    ctx.globalAlpha = 0.55; ctx.fill();

    // 4 label on the near side: the artwork wrapped in vertical strips, snapped to device pixels
    if (tex) {
      const sw = tex.width / N, snap = (x) => Math.round(x * K) / K;
      for (let i = 0; i < N; i++) {
        const a = th0 + i * dth, m = a + dth / 2, cm = Math.cos(m);
        if (cm <= 0.02) continue;
        const x1 = snap(X(lr, a)), x2 = snap(X(lr, a + dth)), off = lr * s * SIN_T * cm;
        if (x2 <= x1) continue;
        ctx.globalAlpha = 1;
        ctx.drawImage(tex, i * sw, 0, sw, tex.height, x1, ly0 + off, x2 - x1, lh);
        ctx.globalAlpha = Math.min(0.7, (1 - cm) * (1 - cm) * 0.85 + 0.02);   // the paper turns away from the light
        ctx.fillStyle = C.hood; ctx.fillRect(x1, ly0 + off, x2 - x1, lh);
      }
    }

    // 5 stopper seen through the neck
    band(1.93, 2.05, 0.27); ctx.fillStyle = '#6B7682'; ctx.globalAlpha = 0.55; ctx.fill();

    // 6 near side of the glass
    ctx.beginPath();
    for (const side of [-1, 1]) GLASS.forEach((p, i) => { const x = cx + side * p[0] * s, y = Yc(p[1]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    halfRing(0, 0.6, true);
    ctx.strokeStyle = C.line; ctx.globalAlpha = 0.92; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.beginPath();                                   // inner wall and edges that face the viewer
    for (const side of [-1, 1]) {
      let on = false;
      for (const p of GLASS) {
        if (p[1] < 0.07 || p[1] > 1.9) continue;
        const x = cx + side * (p[0] - 0.035) * s, y = Yc(p[1]);
        on ? ctx.lineTo(x, y) : ctx.moveTo(x, y); on = true;
      }
    }
    halfRing(0.07, 0.66, true); halfRing(1.5, 0.66, true); halfRing(1.86, 0.36, true); halfRing(1.92, 0.3, true);
    ctx.globalAlpha = 0.38; ctx.lineWidth = 1; ctx.stroke();
    ctx.beginPath();                                   // light on the glass: fixed, it does not turn
    ctx.moveTo(cx - 0.47 * s, Yc(0.2)); ctx.lineTo(cx - 0.47 * s, Yc(1.4));
    ctx.globalAlpha = 0.13; ctx.lineWidth = 3.5; ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 0.38 * s, Yc(0.34)); ctx.lineTo(cx - 0.38 * s, Yc(1.18));
    ctx.moveTo(cx + 0.53 * s, Yc(0.5)); ctx.lineTo(cx + 0.53 * s, Yc(1.36));
    ctx.globalAlpha = 0.2; ctx.lineWidth = 1; ctx.stroke();

    // 7 aluminium crimp with its pleats, and the flip-off cap
    ctx.globalAlpha = 1;
    band(2.045, 2.28, 0.41); ctx.fillStyle = '#B5BFC9'; ctx.fill();
    ctx.beginPath();
    for (let k = 0; k < 30; k++) { const a = rot + (k / 30) * TAU; if (Math.cos(a) <= 0.05) continue; ctx.moveTo(X(0.41, a), Yp(2.085, 0.41, a)); ctx.lineTo(X(0.41, a), Yp(2.24, 0.41, a)); }
    ctx.strokeStyle = '#6B7682'; ctx.globalAlpha = 0.7; ctx.lineWidth = 1; ctx.stroke();
    ctx.globalAlpha = 1;
    band(2.28, 2.44, 0.45); ctx.fillStyle = '#6C89F2'; ctx.fill();
    disc(2.44, 0.45); ctx.fillStyle = C.accent; ctx.fill();
    ctx.beginPath(); halfRing(2.28, 0.45, true); halfRing(2.44, 0.45, true);
    ctx.moveTo(X(0.12, rot), Yp(2.44, 0.12, rot)); ctx.lineTo(X(0.34, rot), Yp(2.44, 0.34, rot));   // moulding mark: it turns
    ctx.strokeStyle = C.hood; ctx.globalAlpha = 0.45; ctx.lineWidth = 1; ctx.stroke();

    ctx.restore();

    // 8 the measurement pass: one ring, cap to base, once
    if (scan !== null) {
      const y = TOP + 0.14 - scan * (TOP + 0.26), r = 0.8;
      const edge = Math.min(1, scan / 0.05, (1 - scan) / 0.05);
      disc(y, r); ctx.fillStyle = C.accent; ctx.globalAlpha = 0.07 * edge; ctx.fill();
      ctx.beginPath(); halfRing(y, r, false);
      ctx.strokeStyle = C.accent; ctx.globalAlpha = 0.4 * edge; ctx.lineWidth = 1; ctx.stroke();
      ctx.beginPath(); halfRing(y, r, true);
      ctx.globalAlpha = edge; ctx.lineWidth = 1.5; ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function tick(now) {
    raf = 0;
    const dt = Math.min(0.05, (now - last) / 1000 || 0); last = now;
    if (!drag) {
      const goal = paused ? 0 : target;
      omega += (goal - omega) * (1 - Math.exp(-dt / settle));       // inertia settles in about three time constants
      if (Math.abs(goal - omega) < 0.0005) omega = goal;
      rot += omega * dt;
    }
    draw();
    if (api.onframe) api.onframe(now);
    if (wants()) raf = requestAnimationFrame(tick);
  }
  const wants = () => visible && !document.hidden && (drag || scan !== null || build < 1 || Math.abs(omega) > 0.0005 || (!paused && target !== 0));
  // one frame at most per display frame, and none at all while the canvas is out of sight
  let once = 0;
  function kick() {
    if (raf) return;
    if (wants()) { last = performance.now(); raf = requestAnimationFrame(tick); }
    else if (visible && !document.hidden && !once) once = requestAnimationFrame(() => { once = 0; if (!raf) draw(); });
  }

  // drag to turn; the surface follows the finger
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    drag = { x: e.clientX, t: e.timeStamp, v: 0 };
    canvas.setPointerCapture(e.pointerId); canvas.classList.add('is-drag'); kick();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const d = (e.clientX - drag.x) / (BODY_R * s), dt = Math.max(1, e.timeStamp - drag.t) / 1000;
    rot += d; drag.v = drag.v * 0.6 + (d / dt) * 0.4; drag.x = e.clientX; drag.t = e.timeStamp;
  });
  const release = () => { if (!drag) return; omega = Math.max(-7, Math.min(7, drag.v)); drag = null; canvas.classList.remove('is-drag'); kick(); };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);

  if ('IntersectionObserver' in window) new IntersectionObserver((es) => { visible = es[0].isIntersecting; kick(); }).observe(canvas);
  document.addEventListener('visibilitychange', kick);
  if ('ResizeObserver' in window) new ResizeObserver(() => { size(); kick(); }).observe(canvas);
  else window.addEventListener('resize', () => { size(); kick(); });

  const api = {
    onframe: null,
    setBuild(b) { build = b; kick(); },
    setScan(p) { scan = p; kick(); },
    setPaused(p) { paused = p; kick(); },
    get paused() { return paused; },
    redraw() { makeLabel(); kick(); },
  };

  size(); makeLabel(); kick();
  if (document.fonts && document.fonts.load) {
    Promise.all([document.fonts.load('500 68px "IBM Plex Mono"'), document.fonts.load('600 30px "IBM Plex Sans"'), document.fonts.load('400 32px "IBM Plex Sans"')]).then(() => { makeLabel(); kick(); });
  }
  return api;
}
