'use strict';
// Renders an HPLC-UV trace from an integrated peak table.
// The peak table (retention time, area %) is the recorded result; the trace is a deterministic
// rendering of it, so the same record always draws the same chromatogram.
const { mulberry32 } = require('./util');

// A trace exported from the instrument is plotted as it is; peak heights are read off the data.
function fromInstrument(hplc) {
  const points = hplc.trace.map((p) => [Math.round(p[0] * 1000) / 1000, Math.round(p[1] * 10) / 10]);
  const run = Number(hplc.run_min) || Math.ceil(points[points.length - 1][0]);
  const yMax = Math.max(...points.map((p) => p[1]));
  const list = (hplc.peaks || []).map((p) => ({ rt: Number(p.rt), area_pct: Number(p.area_pct), name: p.name || '' })).filter((p) => p.rt > 0 && p.area_pct > 0).sort((a, b) => a.rt - b.rt);
  const main = list.reduce((m, p) => (p.area_pct > (m ? m.area_pct : 0) ? p : m), null);
  return {
    run, points, yMax,
    peaks: list.map((p) => ({ ...p, height: Math.max(0, ...points.filter((q) => Math.abs(q[0] - p.rt) <= 0.15).map((q) => q[1])), is_main: p === main })),
  };
}

function buildTrace(hplc) {
  if (Array.isArray(hplc.trace) && hplc.trace.length > 10) return fromInstrument(hplc);
  const run = Number(hplc.run_min) || 20;
  const peaks = (hplc.peaks || []).map((p) => ({ ...p, rt: Number(p.rt), area_pct: Number(p.area_pct) }))
    .filter((p) => p.rt > 0 && p.rt < run && p.area_pct > 0).sort((a, b) => a.rt - b.rt);
  const rnd = mulberry32(Number(hplc.seed) || 1);
  const main = peaks.reduce((m, p) => (p.area_pct > (m ? m.area_pct : 0) ? p : m), null);
  const mainHeight = 900 + rnd() * 500;                 // mAU
  const sigmaOf = (p) => (p === main ? 0.055 + rnd() * 0.015 : 0.04 + rnd() * 0.03);
  const shaped = peaks.map((p) => {
    const sigma = sigmaOf(p);
    return { ...p, sigma, tail: 1.15 + rnd() * 0.35 };
  });
  const mainShape = shaped.find((p) => main && p.rt === main.rt);
  const k = mainShape ? mainHeight * mainShape.sigma / mainShape.area_pct : 1; // height = k * area / sigma
  for (const p of shaped) p.height = k * p.area_pct / p.sigma;

  const drift = (rnd() - 0.5) * 6;
  const step = 0.02;
  const n = Math.round(run / step);
  const points = [];
  let noise = 0;
  for (let i = 0; i <= n; i++) {
    const t = i * step;
    noise = noise * 0.82 + (rnd() - 0.5) * 0.9;          // low-pass filtered detector noise
    let y = 1.5 + drift * (t / run) + noise;
    // injection / solvent front around 1.1 min: a dip followed by a small system peak
    y += -14 * Math.exp(-((t - 1.02) ** 2) / (2 * 0.035 ** 2)) + 22 * Math.exp(-((t - 1.16) ** 2) / (2 * 0.05 ** 2));
    // gradient re-equilibration bump near the end of the run
    y += 5 * Math.exp(-((t - (run - 1.6)) ** 2) / (2 * 0.5 ** 2));
    for (const p of shaped) {
      const d = t - p.rt;
      if (d < -1 || d > 1.6) continue;
      const s = d < 0 ? p.sigma : p.sigma * p.tail;       // tailing on the trailing edge
      y += p.height * Math.exp(-(d * d) / (2 * s * s));
    }
    points.push([Math.round(t * 100) / 100, Math.round(y * 10) / 10]);
  }
  const yMax = Math.max(...points.map((p) => p[1]));
  return {
    run,
    points,
    yMax,
    peaks: shaped.map((p) => ({
      rt: p.rt, area_pct: p.area_pct, name: p.name || '', height: Math.round(p.height * 10) / 10,
      is_main: !!(main && p.rt === main.rt),
    })),
  };
}

// Geometry shared by the on-screen viewer and the PDF so both show the identical curve.
function layout(trace, width, height, pad = { l: 46, r: 14, t: 14, b: 30 }) {
  const top = niceCeil(trace.yMax * 1.08);
  const x = (t) => pad.l + (t / trace.run) * (width - pad.l - pad.r);
  const y = (v) => height - pad.b - (Math.max(v, -20) + 20) / (top + 20) * (height - pad.t - pad.b);
  const xTicks = [];
  const xStep = trace.run <= 12 ? 2 : trace.run <= 30 ? 5 : 10;
  for (let t = 0; t <= trace.run + 1e-9; t += xStep) xTicks.push(t);
  const yTicks = [];
  const yStep = top / 4;
  for (let v = 0; v <= top + 1e-9; v += yStep) yTicks.push(Math.round(v));
  return { x, y, top, pad, xTicks, yTicks, width, height };
}
function niceCeil(v) {
  if (!(v > 0)) return 1;                                // a flat or empty trace still needs a non-zero axis
  const mag = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.2, 1.6, 2, 2.4, 3.2, 4, 5, 6, 8, 10]) if (m * mag >= v) return m * mag;
  return 10 * mag;
}
function svgPath(trace, L) {
  let d = '';
  for (let i = 0; i < trace.points.length; i++) {
    const [t, v] = trace.points[i];
    d += (i ? 'L' : 'M') + L.x(t).toFixed(1) + ' ' + L.y(v).toFixed(1);
  }
  return d;
}

// The compact chromatogram printed on the report sheet: signal as a percentage of the highest point,
// reduced to about two points per pixel so the page and the PDF stay small.
function sheetTrace(hplc, width = 900, height = 150) {
  const trace = buildTrace(hplc);
  const pad = { l: 34, r: 8, t: 8, b: 24 };
  const top = trace.yMax > 0 ? trace.yMax : 1;
  const x = (t) => pad.l + (t / trace.run) * (width - pad.l - pad.r);
  const y = (v) => height - pad.b - Math.max(0, Math.min(1.08, v / top)) / 1.08 * (height - pad.t - pad.b);
  const buckets = Math.max(200, Math.round((width - pad.l - pad.r) * 1.2));
  const size = Math.max(1, Math.ceil(trace.points.length / buckets));
  const pts = [];
  for (let i = 0; i < trace.points.length; i += size) {
    const chunk = trace.points.slice(i, i + size);
    let lo = chunk[0], hi = chunk[0];
    for (const p of chunk) { if (p[1] < lo[1]) lo = p; if (p[1] > hi[1]) hi = p; }
    if (lo === hi) pts.push(lo); else pts.push(...(lo[0] <= hi[0] ? [lo, hi] : [hi, lo]));
  }
  const xy = pts.map(([t, v]) => [Math.round(x(t) * 10) / 10, Math.round(y(v) * 10) / 10]);
  const line = xy.map(([px, py], i) => `${i ? 'L' : 'M'}${px},${py}`).join(' ');
  const base = height - pad.b;
  const xStep = trace.run <= 12 ? 2 : trace.run <= 30 ? 5 : trace.run <= 60 ? 10 : 20;
  const xTicks = [];
  for (let t = 0; t <= trace.run + 1e-9; t += xStep) xTicks.push({ t, x: Math.round(x(t) * 10) / 10, anchor: t === 0 ? 'start' : t + xStep > trace.run + 1e-9 && Math.abs(t - trace.run) < 1e-9 ? 'end' : 'middle' });
  const main = trace.peaks.find((p) => p.is_main) || null;
  const mainX = main ? Math.round(x(main.rt) * 10) / 10 : 0;
  return {
    w: width, h: height, pad, base, run: trace.run, points: xy,
    line, area: xy.length ? `${line} L${xy[xy.length - 1][0]},${base} L${xy[0][0]},${base} Z` : '',
    yTicks: [0, 25, 50, 75, 100].map((v) => ({ v, y: Math.round(y(top * v / 100) * 10) / 10 })),
    xTicks, wavelength: hplc.wavelength_nm || 220, source: hplc.trace_source === 'instrument' ? 'instrument' : 'peak-table',
    main: main ? { rt: main.rt, area_pct: main.area_pct, x: mainX, labelX: mainX > width - 190 ? mainX - 8 : mainX + 8, anchor: mainX > width - 190 ? 'end' : 'start', label: `${main.rt.toFixed(2)} min · ${main.area_pct.toFixed(2)} %` } : null,
    peaks: trace.peaks,
  };
}

module.exports = { buildTrace, layout, svgPath, sheetTrace };
