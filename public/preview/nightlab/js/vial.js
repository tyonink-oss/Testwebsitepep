// The vial: a crimped serum vial turned from the laboratory's lathe profile and lit like a product on a
// dark stage. WebGL 2, no library. One program, seven materials, about 11 draw calls per frame.
// If WebGL 2 is unavailable createVial() returns null and the pre-rendered still stays in place.

// Lathe profile [radius, height] carried over unchanged from the previous site (public/js/site.js, PROF).
// 1 unit = 20 mm, so the vial is 48.8 mm tall and 26.4 mm wide.
export const PROF = [[0, 0], [0.6, 0], [0.66, 0.07], [0.66, 1.5], [0.61, 1.68], [0.36, 1.86], [0.3, 1.92], [0.3, 2.04], [0.41, 2.06], [0.41, 2.28], [0.45, 2.28], [0.45, 2.44], [0, 2.44]];

const SEG = 96;
const TAU = Math.PI * 2;

// ---- geometry -------------------------------------------------------------------------------------

// Round the corners of a control polygon with quadratic fillets. radii[i] belongs to pts[i].
function roundPoly(pts, radii, steps = 7) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i], a = pts[i - 1], b = pts[i + 1];
    const la = Math.hypot(p[0] - a[0], p[1] - a[1]), lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
    const d = Math.min(radii[i] || 0, la * 0.48, lb * 0.48);
    if (d < 1e-4) { out.push(p); continue; }
    const p0 = [p[0] + (a[0] - p[0]) / la * d, p[1] + (a[1] - p[1]) / la * d];
    const p1 = [p[0] + (b[0] - p[0]) / lb * d, p[1] + (b[1] - p[1]) / lb * d];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps, u = 1 - t;
      out.push([u * u * p0[0] + 2 * u * t * p[0] + t * t * p1[0], u * u * p0[1] + 2 * u * t * p[1] + t * t * p1[1]]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

// Turn a profile around the y axis. Returns interleaved position(3) normal(3) uv(2) and indices.
function lathe(profile, seg = SEG, a0 = 0, a1 = TAU, flipU = false) {
  const n = profile.length, v = [], idx = [];
  const nr = [];
  for (let i = 0; i < n; i++) {
    const a = profile[Math.max(0, i - 1)], b = profile[Math.min(n - 1, i + 1)];
    let tx = b[0] - a[0], ty = b[1] - a[1]; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
    nr.push([ty, -tx]);
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= seg; j++) {
      const t = j / seg, ang = a0 + (a1 - a0) * t, c = Math.cos(ang), s = Math.sin(ang);
      v.push(profile[i][0] * c, profile[i][1], profile[i][0] * s, nr[i][0] * c, nr[i][1], nr[i][0] * s, flipU ? 1 - t : t, i / (n - 1));
    }
  }
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < seg; j++) {
    const p = i * (seg + 1) + j, q = p + seg + 1;
    idx.push(p, q, p + 1, p + 1, q, q + 1);
  }
  return { v: new Float32Array(v), i: new Uint16Array(idx) };
}

// Small deterministic value noise for the cake (so every visitor sees the same object).
function hash2(x, y) { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); }
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), w = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * w + (a - b - c + d) * u * w;
}

// The lyophilised cake: a puck that has pulled away from the wall, with an uneven top and one crack.
function cake() {
  const RINGS = 22, S = 72, R = 0.585, H = 0.31, base = 0.075;
  const pos = [];
  const top = (r, a) => {
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    let h = H * (1 - 0.1 * (r / R) * (r / R)) + (vnoise(x * 4.2 + 3, z * 4.2 + 7) - 0.5) * 0.07 + (vnoise(x * 11 + 1, z * 11) - 0.5) * 0.022;
    const crack = Math.abs(x * 0.62 + z * 0.78 + 0.08 + (vnoise(x * 6, z * 6) - 0.5) * 0.1);
    h -= 0.05 * Math.exp(-(crack * crack) / 0.0009);
    return base + h;
  };
  for (let i = 0; i <= RINGS; i++) for (let j = 0; j <= S; j++) {
    const a = j / S * TAU, edge = R * (1 + (vnoise(Math.cos(a) * 3 + 9, Math.sin(a) * 3 + 4) - 0.5) * 0.05);
    const r = edge * Math.sqrt(i / RINGS);
    pos.push([Math.cos(a) * r, top(r, a), Math.sin(a) * r]);
  }
  const SIDE = 5;
  for (let k = 1; k <= SIDE; k++) for (let j = 0; j <= S; j++) {
    const a = j / S * TAU, edge = R * (1 + (vnoise(Math.cos(a) * 3 + 9, Math.sin(a) * 3 + 4) - 0.5) * 0.05);
    const yTop = top(edge, a), y = yTop + (base - yTop) * (k / SIDE);
    const r = edge * (1 + 0.012 * Math.sin(k * 2.1 + a * 5));
    pos.push([Math.cos(a) * r, y, Math.sin(a) * r]);
  }
  const rows = RINGS + SIDE, idx = [];
  for (let i = 0; i < rows; i++) for (let j = 0; j < S; j++) {
    const p = i * (S + 1) + j, q = p + S + 1;
    idx.push(p, p + 1, q, p + 1, q + 1, q);
  }
  const nrm = pos.map(() => [0, 0, 0]);
  for (let t = 0; t < idx.length; t += 3) {
    const a = pos[idx[t]], b = pos[idx[t + 1]], c = pos[idx[t + 2]];
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const k of [idx[t], idx[t + 1], idx[t + 2]]) { nrm[k][0] += nx; nrm[k][1] += ny; nrm[k][2] += nz; }
  }
  const v = [];
  pos.forEach((p, k) => {
    let [nx, ny, nz] = nrm[k]; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    if (k <= S && ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
    v.push(p[0], p[1], p[2], nx, ny, nz, 0, 0);
  });
  // normals must point out of the cake; the winding above gives the opposite on some drivers, so fix by sign
  for (let k = 0; k < pos.length; k++) {
    const o = k * 8, p = pos[k];
    const out = k < (RINGS + 1) * (S + 1) ? v[o + 4] : v[o + 3] * p[0] + v[o + 5] * p[2];
    if (out < 0) { v[o + 3] = -v[o + 3]; v[o + 4] = -v[o + 4]; v[o + 5] = -v[o + 5]; }
  }
  return { v: new Float32Array(v), i: new Uint16Array(idx) };
}

// ---- label texture --------------------------------------------------------------------------------
// The intake label. Every string on it is a field of the record passed in; nothing is invented.
function drawLabel(label) {
  const W = 2048, H = 512, c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  x.fillStyle = '#e8e3d8'; x.fillRect(0, 0, W, H);
  // faint paper tooth
  for (let i = 0; i < 2600; i++) { x.fillStyle = `rgba(0,0,0,${0.012 + hash2(i, 3) * 0.02})`; x.fillRect(hash2(i, 1) * W, hash2(i, 2) * H, 2 + hash2(i, 5) * 3, 1); }
  const ink = '#141312';
  x.fillStyle = ink; x.textBaseline = 'alphabetic';
  let px = 170;
  x.font = '500 122px "Plex Mono", ui-monospace, monospace'; x.fillText(label.code, px, 196);
  x.fillRect(px, 238, 660, 4);
  x.font = '500 74px "Plex Sans", sans-serif'; x.fillText(label.substance, px, 334);
  x.font = '400 48px "Plex Sans", sans-serif'; x.fillStyle = '#3a3835';
  x.fillText(label.line2, px, 412);
  // second block, a third of a turn further on
  px = 1180; x.fillStyle = ink;
  x.font = '500 62px "Plex Sans", sans-serif'; x.fillText(label.lab, px, 186);
  x.fillStyle = '#3a3835'; x.font = '400 48px "Plex Sans", sans-serif';
  (label.note || []).forEach((t, i) => x.fillText(t, px, 272 + i * 70));
  return c;
}

// ---- shaders --------------------------------------------------------------------------------------
const VS = `#version 300 es
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNrm; layout(location=2) in vec2 aUv;
uniform mat4 uVP, uModel;
out vec3 vW, vN, vO; out vec2 vUv;
void main(){ vec4 w = uModel * vec4(aPos, 1.); vW = w.xyz; vO = aPos; vN = mat3(uModel) * aNrm; vUv = aUv; gl_Position = uVP * w; }`;

const FS = `#version 300 es
precision highp float;
in vec3 vW, vN, vO; in vec2 vUv;
uniform vec3 uCam, uLamp, uCap;
uniform vec2 uL;       // x: rim lights, y: key, fill and top
uniform vec2 uBeam;    // x: world x of the light slit, y: intensity
uniform int uMat;      // 0 glass 1 cake 2 label 3 aluminium 4 cap 5 stopper 6 floor
uniform float uSide;   // glass only: -1 far wall, 1 near wall
uniform float uRefl;   // 1 when drawing the mirror image in the floor
uniform float uThin;   // inner glass surface is a little weaker
uniform sampler2D uTex;
out vec4 o;

float hash(vec3 p){ p = fract(p * .3183099 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x){ vec3 i = floor(x), f = fract(x); f = f*f*(3.-2.*f);
  return mix(mix(mix(hash(i), hash(i+vec3(1,0,0)), f.x), mix(hash(i+vec3(0,1,0)), hash(i+vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i+vec3(0,0,1)), hash(i+vec3(1,0,1)), f.x), mix(hash(i+vec3(0,1,1)), hash(i+vec3(1,1,1)), f.x), f.y), f.z); }

float strip(vec3 d, float az, float hw, float e0, float e1, float s){
  float a = atan(d.x, d.z) - az; a = abs(atan(sin(a), cos(a)));
  float e = asin(clamp(d.y, -1., 1.));
  return smoothstep(hw + s, hw - s, a) * smoothstep(e0 - s, e0 + s, e) * smoothstep(e1 + s, e1 - s, e);
}
// The room: one tall softbox front left (key), a narrow one on the right (fill), two strips behind the
// object that draw its edges (the dark-field set-up used to photograph glass) and a top light.
vec3 studio(vec3 d, float rough){
  float s = .045 + rough;
  vec3 c = vec3(.010, .010, .011);
  c += uL.y * 15. * vec3(1., .965, .92) * strip(d, -.98, .19, -.30, .92, s);
  c += uL.y * 3.2 * vec3(.92, .96, 1.) * strip(d, 1.22, .085, -.25, .80, s);
  c += uL.x * 20. * vec3(1., .98, .95) * strip(d, -2.74, .15, -.5, 1.15, s);
  c += uL.x * 20. * vec3(1., .98, .95) * strip(d, 2.74, .15, -.5, 1.15, s);
  c += uL.y * 5.5 * smoothstep(.78, .97, d.y);
  return c;
}
vec3 tone(vec3 c){ c = 1. - exp(-c * 1.05); return pow(c, vec3(1. / 2.2)); }

void main(){
  vec3 V = normalize(uCam - vW);
  vec3 N = normalize(vN);
  float facing = dot(N, V);
  float mirror = uRefl > .5 ? .30 * exp(-3.4 * max(vO.y, 0.)) : 1.;
  float bx = exp(-pow((vW.x - uBeam.x) / .017, 2.)) * uBeam.y;
  float bw = exp(-pow((vW.x - uBeam.x) / .11, 2.)) * uBeam.y;
  vec3 hot = mix(uLamp, vec3(1., .86, .66), .55 * bx);
  vec3 Lk = normalize(vec3(-.80, .52, .58)), Lf = normalize(vec3(.85, .30, .45));

  if (uMat == 0) {
    if (facing * uSide < 0.) discard;
    if (facing < 0.) N = -N;
    float ndv = abs(facing);
    float F = .04 + .96 * pow(1. - ndv, 5.);
    vec3 R = reflect(-V, N);
    vec3 c = studio(R, 0.) * F * uThin;
    c += hot * bx * (.10 + 3.6 * F) * uThin;
    vec3 m = tone(c) * mirror;
    float a = clamp(.5 * F * uL.x + max(m.r, max(m.g, m.b)), 0., 1.) * (uRefl > .5 ? mirror * 2. : 1.);
    o = vec4(m, min(a, 1.));
    return;
  }
  if (uMat == 6) {            // floor: contact shadow and the light slit
    float d2 = dot(vW.xz * vec2(1., 1.25), vW.xz * vec2(1., 1.25));
    float sh = .78 * exp(-d2 / .62) * uL.y;
    float fz = smoothstep(-1.0, -.35, vW.z) * smoothstep(1.25, .5, vW.z);
    float line = exp(-pow((vW.x - uBeam.x) / .011, 2.)) * uBeam.y * fz * .42;
    vec3 c = pow(uLamp, vec3(1. / 2.2)) * line;
    o = vec4(c, clamp(sh + line, 0., 1.));
    return;
  }
  vec3 c;
  if (uMat == 1) {            // lyophilised cake
    // a fine, porous surface: three octaves on rotated axes so that no grid shows through
    const mat3 R1 = mat3(.80, .60, 0., -.36, .48, .80, .48, -.64, .60);
    const mat3 R2 = mat3(.36, .48, .80, -.80, .60, 0., -.48, -.64, .60);
    vec3 q1 = R1 * vO, q2 = R2 * vO;
    float g = noise(q1 * 38.), g2 = noise(q2 * 124.), g3 = noise(q1 * 310.);
    N = normalize(N + (vec3(noise(q2 * 150.), noise(q1 * 150. + 9.), noise(q2 * 150. + 4.)) - .5) * .75);
    float k = max(dot(N, Lk) * .55 + .45, 0.); k *= k;
    float f = max(dot(N, Lf), 0.);
    vec3 alb = vec3(.93, .915, .88) * (.78 + .10 * g + .12 * g2 + .10 * g3);
    c = alb * (.012 + uL.y * (1.75 * k + .08 * f) + uL.x * .05);
    c += alb * (uLamp * bw * 1.1 + hot * bx * 2.6);
  } else if (uMat == 2) {     // paper label
    bool front = facing > 0.;
    if (!front) N = -N;
    vec3 alb = front ? pow(texture(uTex, vUv).rgb, vec3(2.2)) : vec3(.36, .35, .33);
    float edge = smoothstep(0., .012, vUv.x) * smoothstep(1., .988, vUv.x);
    float k = max(dot(N, Lk) * .6 + .4, 0.); k = k * k * (front ? 1. : .35);
    float f = max(dot(N, Lf), 0.);
    c = alb * (.012 + uL.y * (2.0 * k + .07 * f) + uL.x * .02) * mix(.8, 1., edge);
    c += alb * hot * bx * 1.6;
  } else if (uMat == 3) {     // aluminium crimp
    vec3 R = reflect(-V, N);
    float brushed = .92 + .16 * noise(vec3(atan(vO.z, vO.x) * 3., vO.y * 420., 1.));
    vec3 env = studio(R, .30) * vec3(.93, .93, .95) * .42 * brushed;
    float k = max(dot(N, Lk), 0.);
    c = env + vec3(.10) * k * uL.y + hot * bx * .9;
  } else if (uMat == 4) {     // flip-off cap, matt plastic
    vec3 R = reflect(-V, N);
    float ndv = max(facing, 0.);
    float F = .04 + .96 * pow(1. - ndv, 5.);
    float k = max(dot(N, Lk) * .6 + .4, 0.); k *= k;
    float f = max(dot(N, Lf), 0.);
    float topl = smoothstep(.2, 1., N.y);
    c = uCap * (.02 + uL.y * (1.0 * k + .10 * f + .55 * topl)) + studio(R, .22) * F * .7;
    c += (uCap + .15) * hot * bx * 1.4;
  } else {                    // rubber stopper
    float k = max(dot(N, Lk) * .5 + .5, 0.);
    c = vec3(.035, .034, .036) * (.2 + uL.y * k * 1.4);
  }
  vec3 m = tone(c) * mirror;
  o = vec4(m, uRefl > .5 ? mirror * 1.6 : 1.);
}`;

// ---- small matrix helpers -------------------------------------------------------------------------
function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
}
function lookAt(e, t) {
  let zx = e[0] - t[0], zy = e[1] - t[1], zz = e[2] - t[2]; let l = Math.hypot(zx, zy, zz); zx /= l; zy /= l; zz /= l;
  let xx = zz, xy = 0, xz = -zx; l = Math.hypot(xx, xy, xz); xx /= l; xz /= l;        // up = (0,1,0)
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  return [xx, yx, zx, 0, xy, yy, zy, 0, xz, yz, zz, 0, -(xx * e[0] + xy * e[1] + xz * e[2]), -(yx * e[0] + yy * e[1] + yz * e[2]), -(zx * e[0] + zy * e[1] + zz * e[2]), 1];
}
function mul(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}
function hexLinear(hex) { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.pow(v / 255, 2.2)); }

// ---- public ---------------------------------------------------------------------------------------
export function createVial(canvas, opts = {}) {
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: true, powerPreference: 'low-power' });
  if (!gl) return null;

  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  let prog;
  try {
    prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  } catch (e) { return null; }
  gl.useProgram(prog);
  const U = {}; for (const n of ['uVP', 'uModel', 'uCam', 'uLamp', 'uCap', 'uL', 'uBeam', 'uMat', 'uSide', 'uRefl', 'uThin', 'uTex']) U[n] = gl.getUniformLocation(prog, n);

  const mesh = (m) => {
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, m.v, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 32, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 32, 24);
    const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.i, gl.STATIC_DRAW);
    return { vao, n: m.i.length };
  };

  // Glass: the previous profile up to the neck, corners rounded; the crimp and cap use its last four points.
  const outer = roundPoly([[0, 0], PROF[1], PROF[2], PROF[3], PROF[4], PROF[5], PROF[6], PROF[7], [0.3, 2.07]], [0, 0.035, 0.045, 0.13, 0.12, 0.07, 0.045, 0, 0]);
  const inner = roundPoly([[0, 0.075], [0.55, 0.068], [0.622, 0.13], [0.622, 1.49], [0.574, 1.662], [0.332, 1.842], [0.262, 1.905], [0.262, 2.07]], [0, 0.06, 0.05, 0.12, 0.11, 0.06, 0.035, 0]);
  const M = {
    outer: mesh(lathe(outer)),
    inner: mesh(lathe(inner)),
    cake: mesh(cake()),
    label: mesh(lathe([[0.672, 0.56], [0.672, 1.30]], 64, 0, 4.5, true)),
    crimp: mesh(lathe(roundPoly([[0.302, 2.025], [0.398, 2.045], PROF[8], PROF[9], [0.36, 2.287]], [0, 0.018, 0.012, 0.012, 0]), 72)),
    cap: mesh(lathe(roundPoly([[0.405, 2.262], [0.45, 2.268], PROF[11], [0, 2.44]], [0, 0.012, 0.03, 0]), 72)),
    stopper: mesh(lathe([[0, 1.935], [0.25, 1.935], [0.25, 2.07]], 40)),
    floor: mesh({ v: new Float32Array([-4, 0, -2, 0, 1, 0, 0, 0, 4, 0, -2, 0, 1, 0, 1, 0, 4, 0, 2.4, 0, 1, 0, 1, 1, -4, 0, 2.4, 0, 1, 0, 0, 1]), i: new Uint16Array([0, 2, 1, 0, 3, 2]) }),
  };

  const tex = gl.createTexture();
  const setLabel = (label) => {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, drawLabel(label));
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const an = gl.getExtension('EXT_texture_filter_anisotropic');
    if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    dirty = true;
  };

  // camera: a long lens a little above the object
  const VIEW = { y0: opts.y0 ?? -0.52, y1: opts.y1 ?? 2.62, dist: 11, pitch: 0.135 };
  const state = { yaw: opts.yaw ?? 0, rim: 1, key: 1, beamX: 0, beamI: 0 };
  let W = 0, H = 0, pxPerUnit = 1, vp, eye, dirty = true;
  const lamp = hexLinear(opts.lamp || '#f2a65a'), capCol = hexLinear(opts.cap || '#d9792f');

  function resize() {
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    const budget = 1.2e6;                                            // backing store never above 1.2 megapixels
    if (r.width * r.height * dpr * dpr > budget) dpr = Math.sqrt(budget / (r.width * r.height));
    const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (w === canvas.width && h === canvas.height && W === r.width) return;
    canvas.width = w; canvas.height = h; W = r.width; H = r.height;
    const span = VIEW.y1 - VIEW.y0, cy = (VIEW.y0 + VIEW.y1) / 2;
    const fov = 2 * Math.atan(span / 2 / VIEW.dist);
    eye = [0, cy + Math.sin(VIEW.pitch) * VIEW.dist, Math.cos(VIEW.pitch) * VIEW.dist];
    vp = mul(perspective(fov, w / h, 4, 30), lookAt(eye, [0, cy, 0]));
    pxPerUnit = H / span;
    gl.viewport(0, 0, w, h);
    dirty = true;
  }

  function model(yaw, mirror) {
    const c = Math.cos(yaw), s = Math.sin(yaw), m = mirror ? -1 : 1;
    return [c, 0, -s, 0, 0, m, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
  }
  const draw = (m) => { gl.bindVertexArray(m.vao); gl.drawElements(gl.TRIANGLES, m.n, gl.UNSIGNED_SHORT, 0); };

  function object(refl) {
    gl.uniform1f(U.uRefl, refl ? 1 : 0);
    gl.uniformMatrix4fv(U.uModel, false, model(state.yaw, refl));
    gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
    if (refl) { gl.enable(gl.BLEND); } else gl.disable(gl.BLEND);
    gl.uniform1i(U.uMat, 5); draw(M.stopper);
    gl.uniform1i(U.uMat, 1); draw(M.cake);
    gl.uniform1i(U.uMat, 2); draw(M.label);
    gl.uniform1i(U.uMat, 3); draw(M.crimp);
    gl.uniform1i(U.uMat, 4); draw(M.cap);
    gl.enable(gl.BLEND); gl.depthMask(false);
    gl.uniform1i(U.uMat, 0);
    gl.uniform1f(U.uSide, -1); gl.uniform1f(U.uThin, 1); draw(M.outer); gl.uniform1f(U.uThin, 0.6); draw(M.inner);
    gl.uniform1f(U.uSide, 1); draw(M.inner); gl.uniform1f(U.uThin, 1); draw(M.outer);
    gl.depthMask(true);
  }

  function render() {
    if (!vp) return;
    dirty = false;
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniformMatrix4fv(U.uVP, false, vp); gl.uniform3fv(U.uCam, eye);
    gl.uniform3fv(U.uLamp, lamp); gl.uniform3fv(U.uCap, capCol);
    gl.uniform2f(U.uL, state.rim, state.key); gl.uniform2f(U.uBeam, state.beamX, state.beamI);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(U.uTex, 0);
    // floor first: shadow and slit of light, then the mirror image, then the object itself
    gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND);
    gl.uniform1f(U.uRefl, 0); gl.uniformMatrix4fv(U.uModel, false, model(0, false)); gl.uniform1i(U.uMat, 6); draw(M.floor);
    object(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    object(false);
  }

  // ---- motion: slow turn, drag with inertia, pause -------------------------------------------------
  const IDLE = -TAU / 24;                // one turn in 24 s; the label travels right to left, the way it is read
  let playing = false, visible = true, raf = 0, last = 0, vel = IDLE, dragging = false, lastX = 0, lastT = 0, userPaused = false;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');

  function frame(now) {
    raf = 0;
    const dt = Math.min(0.25, (now - last) / 1000); last = now;
    if (!dragging) {
      const target = (userPaused || reduce.matches) ? 0 : IDLE;
      vel += (target - vel) * Math.min(1, dt / 0.3);            // settles back to idle in about 0.9 s
      state.yaw += vel * dt;
    }
    if (opts.onFrame) opts.onFrame(now);
    render();
    const moving = Math.abs(vel) > 0.002 || dragging || state.beamI > 0 || (opts.busy && opts.busy());
    if (visible && !document.hidden && moving) raf = requestAnimationFrame(frame);
    else playing = false;
  }
  function wake() { if (!playing && visible && !document.hidden) { playing = true; last = performance.now(); raf = requestAnimationFrame(frame); } }

  canvas.addEventListener('pointerdown', (e) => { dragging = true; lastX = e.clientX; lastT = performance.now(); vel = 0; canvas.setPointerCapture(e.pointerId); canvas.classList.add('is-dragging'); wake(); });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const now = performance.now(), dx = e.clientX - lastX, dt = Math.max(8, now - lastT) / 1000;
    const dyaw = dx / (0.66 * pxPerUnit);                       // the surface follows the finger
    state.yaw += dyaw; vel = vel * 0.6 + (dyaw / dt) * 0.4; lastX = e.clientX; lastT = now;
  });
  const up = () => { if (!dragging) return; dragging = false; canvas.classList.remove('is-dragging'); vel = Math.max(-6, Math.min(6, vel)); wake(); };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { state.yaw += (e.key === 'ArrowLeft' ? -1 : 1) * 0.2; dirty = true; wake(); if (!playing) render(); e.preventDefault(); } });

  if ('IntersectionObserver' in window) new IntersectionObserver((es) => { visible = es[0].isIntersecting; if (visible) wake(); }).observe(canvas);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
  if ('ResizeObserver' in window) new ResizeObserver(() => { resize(); if (!playing) render(); }).observe(canvas);
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); if (opts.onLost) opts.onLost(); });

  resize();
  if (opts.label) setLabel(opts.label);

  return {
    setLabel,
    set(o) { Object.assign(state, o); dirty = true; if (!playing) { if (visible) wake(); } },
    get yaw() { return state.yaw; },
    // world x of a point that sits `px` CSS pixels right of the canvas centre, at the vial's axis
    worldX(px) { return px / pxPerUnit; },
    get width() { return W; },
    pause(p) { userPaused = p; wake(); },
    get paused() { return userPaused; },
    renderNow() { resize(); render(); },
    wake,
  };
}
