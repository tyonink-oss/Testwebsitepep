// Catalog: filter as you type (name, alias, CAS), filter by class, keep both in the address.
// All 89 rows are in the markup; this module only hides what does not match.
import './site.js';

const form = document.querySelector('[data-catalog-form]');
const input = form.querySelector('#q');
const select = form.querySelector('#cat');
const clear = form.querySelector('.searchbar__clear');
const countLine = document.querySelector('[data-count-line]');
const unknown = document.querySelector('[data-unknown]');
const none = document.querySelector('[data-none]');
const colhead = document.querySelector('.colhead');
const sections = [...document.querySelectorAll('.class')];
const links = [...document.querySelectorAll('[data-cat]')];
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-–,()+/.:]/g, '');
const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const rows = [...document.querySelectorAll('.trow')].map((el) => ({
  el, cat: el.closest('.class').dataset.class,
  name: el.dataset.name, aka: el.dataset.aka, cas: el.dataset.cas,
  keys: [norm(el.dataset.name), norm(el.dataset.aka), norm(el.dataset.cas)],
  hl: { name: el.querySelector('[data-hl="name"]'), aka: el.querySelector('[data-hl="aka"]'), cas: el.querySelector('[data-hl="cas"]') }
}));
const total = rows.length;
const classNames = Object.fromEntries(sections.map((s) => [s.dataset.class, s.querySelector('h2').textContent]));
const state = { q: '', cat: '' };

// underline the part that matched; the match is found on the letters and digits only, so "bpc157" finds "BPC-157"
function highlight(node, text, q) {
  if (!node) return;
  if (!q) { node.textContent = text; return; }
  const map = [];
  let flat = '';
  for (let i = 0; i < text.length; i++) { const c = norm(text[i]); if (c) { flat += c; map.push(i); } }
  const at = flat.indexOf(q);
  if (at < 0) { node.textContent = text; return; }
  const a = map[at], b = map[at + q.length - 1] + 1;
  node.innerHTML = escapeHtml(text.slice(0, a)) + '<mark>' + escapeHtml(text.slice(a, b)) + '</mark>' + escapeHtml(text.slice(b));
}

function apply(push = true) {
  const q = norm(state.q);
  const perClass = {};
  let shown = 0, matchedAll = 0;
  for (const r of rows) {
    const hit = !q || r.keys.some((k) => k.includes(q));
    if (hit) { matchedAll += 1; perClass[r.cat] = (perClass[r.cat] || 0) + 1; }
    const visible = hit && (!state.cat || r.cat === state.cat);
    r.el.hidden = !visible;
    if (visible) shown += 1;
    highlight(r.hl.name, r.name, q); highlight(r.hl.aka, r.aka, q); highlight(r.hl.cas, r.cas, q);
  }
  for (const s of sections) s.hidden = !rows.some((r) => r.cat === s.dataset.class && !r.el.hidden);

  // the index shows how many analyses of each class match the search
  for (const a of links) {
    const c = a.dataset.cat, badge = a.querySelector('[data-count]');
    if (badge) { const n = c ? (perClass[c] || 0) : matchedAll; badge.textContent = String(n); a.classList.toggle('is-empty', n === 0); }
    if (a.closest('.index')) a.setAttribute('aria-current', String(c === state.cat));
  }
  select.value = state.cat;
  clear.hidden = !state.q;

  const where = state.cat ? ` in ${classNames[state.cat]}` : '';
  const quoted = `“${state.q.trim()}”`;
  countLine.textContent = '';
  if (!q) countLine.textContent = state.cat ? `${shown} analyses${where}` : `${total} analyses`;
  else if (shown) countLine.append(`${shown} of ${total} analyses match ${quoted}${where}`);
  else countLine.append(`Nothing matches ${quoted}${where}`);
  if (q && !shown && state.cat && matchedAll) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'textbtn'; b.textContent = `Show the ${matchedAll} in other classes`;
    b.addEventListener('click', () => { state.cat = ''; apply(); });
    countLine.append('. ', b);
  }
  none.hidden = !(q && !matchedAll);
  unknown.hidden = (!!q && matchedAll > 0) || !!state.cat;
  colhead.hidden = shown === 0;

  if (push) {
    const params = new URLSearchParams();
    if (state.q.trim()) params.set('q', state.q.trim());
    if (state.cat) params.set('cat', state.cat);
    const qs = params.toString();
    history.replaceState(null, '', qs ? `?${qs}` : window.location.pathname);
  }
}

input.addEventListener('input', () => { state.q = input.value; apply(); });
select.addEventListener('change', () => { state.cat = select.value; apply(); toList(); });
form.addEventListener('submit', (e) => { e.preventDefault(); state.q = input.value; apply(); input.blur(); toList(); });
form.addEventListener('reset', () => { window.setTimeout(() => { state.q = ''; apply(); input.focus(); }); });
for (const a of links) a.addEventListener('click', (e) => { e.preventDefault(); state.cat = a.dataset.cat; apply(); toList(); });
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== input && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) { e.preventDefault(); input.focus(); input.select(); }
  else if (e.key === 'Escape' && document.activeElement === input && input.value) { input.value = ''; state.q = ''; apply(); }
});

// after a filter change the list starts under the search bar, without moving a list that is already there
function toList() {
  const list = document.querySelector('.catalog__list');
  const top = list.getBoundingClientRect().top, bar = form.getBoundingClientRect().height;
  if (top < bar - 4) window.scrollTo({ top: window.scrollY + top - bar - 16 });
}

// start from the address: ?q= and ?cat= (the home page links here), or #slug for one test
const params = new URLSearchParams(window.location.search);
state.q = params.get('q') || '';
state.cat = classNames[params.get('cat')] ? params.get('cat') : '';
input.value = state.q;
if (state.q || state.cat) apply(false);
