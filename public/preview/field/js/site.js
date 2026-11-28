/* Site-wide behaviour: the phone menu, focus for the ID doors, copy buttons,
   and a notice for links to pages that are not part of this prototype. */

const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

// ---- phone menu: opens in 320 ms, closes on Escape, outside tap and link activation
const btn = $('[data-menu]'), nav = $('#site-nav');
if (btn && nav) {
  const set = (open, focus) => {
    nav.classList.toggle('is-open', open);
    btn.setAttribute('aria-expanded', String(open));
    btn.textContent = open ? 'Close' : 'Menu';
    if (open && focus) { const a = $('a', nav); if (a) a.focus(); }
  };
  btn.addEventListener('click', () => set(!nav.classList.contains('is-open'), true));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && nav.classList.contains('is-open')) { set(false); btn.focus(); } });
  document.addEventListener('click', (e) => { if (nav.classList.contains('is-open') && !nav.contains(e.target) && e.target !== btn) set(false); });
  nav.addEventListener('click', (e) => { if (e.target.closest('a')) set(false); });
}

// ---- arriving at #verify or #track puts the cursor in that field
const focusDoor = () => {
  const id = location.hash.slice(1);
  if (id !== 'verify' && id !== 'track') return;
  const input = $('#' + id + ' input');
  if (input) input.focus({ preventScroll: false });
};
window.addEventListener('hashchange', focusDoor);
if (location.hash) requestAnimationFrame(focusDoor);

// ---- copy buttons confirm themselves for 1.6 s
$$('[data-copy]').forEach((b) => {
  const label = b.textContent;
  b.addEventListener('click', async () => {
    const src = $(b.dataset.copy);
    try { await navigator.clipboard.writeText(src ? src.textContent.trim() : ''); b.textContent = 'Copied'; }
    catch (e) { b.textContent = 'Select and copy'; }
    setTimeout(() => { b.textContent = label; }, 1600);
  });
});

// ---- prototype only: say so when a link leads to a page that was not built
let note, noteTimer;
const say = (what) => {
  if (!note) { note = document.createElement('p'); note.className = 'proto-note'; note.setAttribute('role', 'status'); document.body.appendChild(note); }
  note.textContent = what + ' is not part of this prototype.';
  note.classList.add('is-on');
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => note.classList.remove('is-on'), 2600);
};
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-unbuilt]');
  if (a) { e.preventDefault(); say(a.dataset.unbuilt); }
});
document.addEventListener('submit', (e) => {
  const f = e.target.closest('form[data-unbuilt]');
  if (f) { e.preventDefault(); say(f.dataset.unbuilt); }
});
