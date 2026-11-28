// Shared behaviour: the phone menu, copy buttons and forms that have no destination in this prototype.

import { token } from './motion.js';

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// ---- phone menu: opens in 200 ms, closes on Escape, outside tap and link activation ---------------
const btn = $('.menu-btn'), nav = $('#nav');
if (btn && nav) {
  btn.hidden = false;
  const set = (open, focus) => {
    nav.classList.toggle('is-open', open);
    btn.setAttribute('aria-expanded', String(open));
    btn.textContent = open ? 'Close' : 'Menu';
    if (open && focus) { const first = $('a', nav); if (first) first.focus(); }
  };
  const isOpen = () => btn.getAttribute('aria-expanded') === 'true';
  btn.addEventListener('click', () => set(!isOpen(), true));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen()) { set(false); btn.focus(); } });
  document.addEventListener('pointerdown', (e) => { if (isOpen() && !nav.contains(e.target) && !btn.contains(e.target)) set(false); });
  nav.addEventListener('click', (e) => { if (e.target.closest('a')) set(false); });
}

// ---- copy buttons: the label confirms for 1.6 s (--t-6) -----------------------------------------------------
$$('[data-copy]').forEach((b) => {
  const label = b.textContent;
  b.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; } catch (e) { b.textContent = 'Not copied'; }
    setTimeout(() => { b.textContent = label; }, token('--t-6'));
  });
});

// ---- prototype only: a form whose destination page is not built says so in place --------------------
$$('form[data-proto]').forEach((f) => {
  f.addEventListener('submit', (e) => {
    // a form with data-only goes through when its value is the one record this prototype holds
    const only = f.dataset.only, field = $('input', f);
    if (only && field.value.trim().toUpperCase() === only) return;
    e.preventDefault();
    const out = $('[data-proto-msg]', f);
    if (out) out.textContent = f.dataset.proto;
  });
});
