// Motion tokens live in css/site.css. Script reads them from there and uses nothing else.
export const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const root = getComputedStyle(document.documentElement);
export const ms = (name) => parseFloat(root.getPropertyValue(name)) || 0;
export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

// cubic-bezier(x1, y1, x2, y2) as a function of time
export function bezier(x1, y1, x2, y2) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const fx = (t) => ((ax * t + bx) * t + cx) * t, fy = (t) => ((ay * t + by) * t + cy) * t;
  return (x) => {
    if (x <= 0) return 0; if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 6; i++) { const d = (3 * ax * t + 2 * bx) * t + cx; if (Math.abs(d) < 1e-6) break; t -= (fx(t) - x) / d; }
    return fy(clamp(t));
  };
}
export const easeEnter = bezier(0.2, 0.8, 0.2, 1);
export const easeStandard = bezier(0.3, 0, 0.1, 1);
