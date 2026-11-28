// Motion tokens live in CSS (system.css). Script reads them from there, so no duration or curve is a literal in JS
// except the linear instrument clocks, which are derived from the same tokens.

const root = document.documentElement;
const cache = new Map();

function token(name) {
  if (!cache.has(name)) cache.set(name, getComputedStyle(root).getPropertyValue(name).trim());
  return cache.get(name);
}

export function ms(name) {
  const v = token(name);
  if (v.endsWith('ms')) return parseFloat(v);
  if (v.endsWith('s')) return parseFloat(v) * 1000;
  return 0;
}

export const easing = (name) => token(name) || 'ease';

export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
export const wait = (duration) => new Promise((resolve) => window.setTimeout(resolve, duration));
