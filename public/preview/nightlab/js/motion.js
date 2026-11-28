// Motion tokens for script. Durations and curves are read from the CSS custom properties in site.css,
// so there is one place to change them and no literal timing in any module.

const css = () => getComputedStyle(document.documentElement);
const cache = new Map();

export function token(name) {
  if (!cache.has(name)) {
    const raw = css().getPropertyValue(name).trim();
    cache.set(name, raw.endsWith('ms') ? parseFloat(raw) : raw.endsWith('s') ? parseFloat(raw) * 1000 : parseFloat(raw));
  }
  return cache.get(name);
}

// cubic-bezier(x1, y1, x2, y2) as a function of time, solved by bisection
export function ease(name) {
  const key = 'ease:' + name;
  if (cache.has(key)) return cache.get(key);
  const m = css().getPropertyValue(name).match(/cubic-bezier\(([^)]+)\)/);
  const [x1, y1, x2, y2] = m ? m[1].split(',').map(Number) : [0, 0, 1, 1];
  const bez = (a, b, t) => 3 * a * (1 - t) * (1 - t) * t + 3 * b * (1 - t) * t * t + t * t * t;
  const fn = (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let lo = 0, hi = 1, t = x;
    for (let i = 0; i < 20; i++) {
      const v = bez(x1, x2, t);
      if (Math.abs(v - x) < 1e-4) break;
      if (v < x) lo = t; else hi = t;
      t = (lo + hi) / 2;
    }
    return bez(y1, y2, t);
  };
  cache.set(key, fn);
  return fn;
}

const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
export const reducedMotion = () => mq.matches;

// run fn(k) with k from 0 to 1 over `ms`, on the given curve token (or linear)
export function tween(ms, fn, curve) {
  if (reducedMotion() || ms <= 0) { fn(1); return Promise.resolve(); }
  const e = curve ? ease(curve) : (k) => k;
  return new Promise((done) => {
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms);
      fn(e(k));
      if (k < 1) requestAnimationFrame(step); else done();
    };
    requestAnimationFrame(step);
  });
}
