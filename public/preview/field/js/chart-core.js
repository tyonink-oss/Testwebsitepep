/*
 * Chromatogram, drawing only. Pure functions that turn the record's chromatogram
 * ({ run_min, points_minutes_mAU, peaks }) into SVG markup at an exact pixel size, so
 * labels are always 13 px. Used by the page generator (static chart in the HTML, which
 * is what a visitor without JavaScript sees) and by chart.js (interactive chart).
 *
 * Scale: full scale is -60 to 1500 mAU. "Baseline x25" is the same drawing scaled 25
 * times about the 0 mAU line, so the switch can be animated as a transform.
 */

export const Y_MIN = -60;
export const Y_MAX = 1500;
export const ZOOM = 25;
export const Y_TICKS = [0, 500, 1000, 1500];
export const X_TICKS = [0, 5, 10, 15, 20];

const PADS = {
  full: { l: 56, r: 20, t: 40, b: 44 },
  compact: { l: 46, r: 10, t: 36, b: 40 },
  strip: { l: 50, r: 12, t: 24, b: 38 }
};

const n1 = (v) => (Math.round(v * 10) / 10).toString();
export const fix = (v, d) => Number(v).toFixed(d).replace('-', '−');

export function layout(d, o) {
  const pad = PADS[o.variant || 'full'];
  const pw = o.w - pad.l - pad.r, ph = o.h - pad.t - pad.b;
  const x = (t) => pad.l + (t / d.run_min) * pw;
  const y = (v) => pad.t + ((Y_MAX - v) / (Y_MAX - Y_MIN)) * ph;
  return { pad, pw, ph, x, y, y0: y(0), w: o.w, h: o.h };
}

// integration window drawn under each peak: from where it leaves the baseline to where it returns
export function peakWindows(d) {
  return d.peaks.map((p, i) => {
    const before = p.is_main ? 0.26 : 0.16, after = p.is_main ? 0.36 : 0.2;
    return { i, rt: p.rt, t0: p.rt - before, t1: p.rt + after };
  });
}

export function nearestIndex(d, t) {
  const pts = d.points_minutes_mAU, step = d.run_min / (pts.length - 1);
  return Math.max(0, Math.min(pts.length - 1, Math.round(t / step)));
}

export function nearestPeak(d, t) {
  let best = 0;
  d.peaks.forEach((p, i) => { if (Math.abs(p.rt - t) < Math.abs(d.peaks[best].rt - t)) best = i; });
  return best;
}

export function chartSvg(d, o) {
  const L = layout(d, o), { pad, pw, ph, x, y, y0 } = L;
  const pts = d.points_minutes_mAU, id = o.id || 'c';
  const strip = o.variant === 'strip';
  const trace = 'M' + pts.map(([t, v]) => n1(x(t)) + ' ' + n1(y(v))).join('L');
  const areas = peakWindows(d).map((win) => {
    const seg = pts.filter(([t]) => t >= win.t0 && t <= win.t1);
    if (seg.length < 2) return '';
    return 'M' + seg.map(([t, v]) => n1(x(t)) + ' ' + n1(y(v))).join('L') + 'Z';
  }).join('');
  const main = d.peaks.find((p) => p.is_main) || d.peaks[0];
  const right = pad.l + pw, bottom = pad.t + ph;
  let s = '';
  s += '<svg class="chart-svg" xmlns="http://www.w3.org/2000/svg" width="' + o.w + '" height="' + o.h + '" viewBox="0 0 ' + o.w + ' ' + o.h + '" role="img" aria-label="' + (o.label || '') + '">';
  s += '<defs><clipPath id="' + id + '-plot"><rect x="' + pad.l + '" y="' + pad.t + '" width="' + pw + '" height="' + (ph + 1) + '"/></clipPath></defs>';
  // horizontal rules
  s += '<g class="c-grid">' + Y_TICKS.filter((v) => v > 0).map((v) => '<line x1="' + pad.l + '" x2="' + right + '" y1="' + n1(y(v)) + '" y2="' + n1(y(v)) + '"/>').join('') + '</g>';
  // the trace: pen (clip from the left) > zoom (scale about 0 mAU) > area + line
  s += '<g clip-path="url(#' + id + '-plot)"><g class="c-pen"><g class="c-zoom" style="transform-origin:0 ' + n1(y0) + 'px">';
  s += '<path class="c-area" d="' + areas + '"/><path class="c-trace" d="' + trace + '" vector-effect="non-scaling-stroke"/>';
  s += '</g></g></g>';
  // axes
  s += '<g class="c-axis"><line x1="' + pad.l + '" x2="' + pad.l + '" y1="' + pad.t + '" y2="' + bottom + '"/><line x1="' + pad.l + '" x2="' + right + '" y1="' + bottom + '" y2="' + bottom + '"/>';
  s += X_TICKS.map((t) => '<line x1="' + n1(x(t)) + '" x2="' + n1(x(t)) + '" y1="' + bottom + '" y2="' + (bottom + 5) + '"/>').join('') + '</g>';
  s += '<g class="c-text">';
  s += X_TICKS.filter((t, i) => !strip || i % 2 === 0).map((t) => {
    const last = t === X_TICKS[X_TICKS.length - 1], first = t === X_TICKS[0];
    return '<text x="' + n1(x(t)) + '" y="' + (bottom + 21) + '" text-anchor="' + (last ? 'end' : first ? 'start' : 'middle') + '">' + t + (last ? ' min' : '') + '</text>';
  }).join('');
  s += '<text x="' + (pad.l - 8) + '" y="' + (pad.t - (strip ? 9 : 14)) + '" text-anchor="end">mAU</text>';
  s += '<g class="c-yfull">' + Y_TICKS.map((v) => '<text x="' + (pad.l - 8) + '" y="' + n1(y(v) + 4.5) + '" text-anchor="end">' + v + '</text>').join('') + '</g>';
  if (!strip) s += '<g class="c-yzoom">' + Y_TICKS.map((v) => '<text x="' + (pad.l - 8) + '" y="' + n1(y(v) + 4.5) + '" text-anchor="end">' + (v / ZOOM) + '</text>').join('') + '</g>';
  s += '</g>';
  // integrated peaks: the number from the peak table above the plot, a short stem below it
  if (!strip) {
    s += '<g class="c-peaks">' + d.peaks.map((p, i) => {
      const px = n1(x(p.rt));
      return '<g class="c-peak' + (p.is_main ? ' is-main' : '') + '" data-peak="' + i + '" style="--at:' + (p.rt / d.run_min).toFixed(4) + '">' +
        '<rect class="c-peak-bg" x="' + n1(x(p.rt) - 9) + '" y="' + (pad.t - 30) + '" width="18" height="20"/>' +
        '<text x="' + px + '" y="' + (pad.t - 15) + '" text-anchor="middle">' + (i + 1) + '</text>' +
        '<line x1="' + px + '" x2="' + px + '" y1="' + (pad.t - 8) + '" y2="' + (pad.t - 2) + '"/></g>';
    }).join('') + '</g>';
    s += '<g class="c-guide" data-guide><line x1="0" x2="0" y1="' + pad.t + '" y2="' + bottom + '"/></g>';
  }
  // main peak named on the plot
  const lx = x(main.rt) + 12, anchor = lx + 150 > o.w ? 'end' : 'start';
  s += '<g class="c-mainlabel" style="--at:' + (main.rt / d.run_min).toFixed(4) + '"><text class="c-name" x="' + n1(anchor === 'end' ? x(main.rt) - 12 : lx) + '" y="' + n1(pad.t + 18) + '" text-anchor="' + anchor + '">' + main.name + '</text>' +
    '<text x="' + n1(anchor === 'end' ? x(main.rt) - 12 : lx) + '" y="' + n1(pad.t + 36) + '" text-anchor="' + anchor + '">' + fix(main.rt, 2) + ' min</text></g>';
  // reading cursor
  if (!strip) s += '<g class="c-cursor" data-cursor><line x1="0" x2="0" y1="' + pad.t + '" y2="' + bottom + '"/><rect x="-4" y="-4" width="8" height="8"/></g>';
  s += '</svg>';
  return s;
}
