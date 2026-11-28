// Shared behaviour: confirmations and small conveniences. Every page works without it.
import { ms } from './motion.js';

// copy buttons confirm themselves for 1.6 s
for (const b of document.querySelectorAll('[data-copy]')) {
  const label = b.textContent;
  b.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); } catch (e) { return; }
    b.textContent = 'Copied'; b.dataset.done = '';
    setTimeout(() => { b.textContent = label; delete b.dataset.done; }, ms('--t-6'));
  });
}

// submit buttons show that the request is on its way and cannot be sent twice
for (const f of document.querySelectorAll('form[data-once]')) {
  f.addEventListener('submit', (e) => {
    const b = f.querySelector('button[type="submit"], button:not([type])');
    if (!b) return;
    if (b.getAttribute('aria-busy') === 'true') { e.preventDefault(); return; }
    b.setAttribute('aria-busy', 'true');
  });
}
window.addEventListener('pageshow', () => { for (const b of document.querySelectorAll('[aria-busy="true"]')) b.removeAttribute('aria-busy'); });

for (const b of document.querySelectorAll('[data-print]')) b.addEventListener('click', () => window.print());

// a door reached from the navigation takes the focus
function door() {
  const t = location.hash && document.querySelector(location.hash + '.door input');
  if (t) t.focus({ preventScroll: false });
}
window.addEventListener('hashchange', door); door();
