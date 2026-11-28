// Behaviour shared by every page: the phone menu. Everything else on a page works without this file.

const toggle = document.querySelector('.nav-toggle');
const nav = document.getElementById('nav');

if (toggle && nav) {
  const set = (open, focus) => {
    nav.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? 'Close' : 'Menu';
    if (open && focus) { const first = nav.querySelector('a'); if (first) first.focus(); }
  };
  toggle.addEventListener('click', () => set(toggle.getAttribute('aria-expanded') !== 'true', true));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') { set(false); toggle.focus(); }
  });
  document.addEventListener('click', (e) => {
    if (toggle.getAttribute('aria-expanded') !== 'true') return;
    if (e.target.closest('.nav a') || !e.target.closest('.site-header')) set(false);
  });
}
