// Catalog: filters the list while typing (name, alias, CAS), by class, and sorts within classes.
// The rows are in the HTML; this only hides, marks and reorders them, and keeps the address in step so
// a filtered view can be shared. Nothing animates: a filter should feel instant.

import { $, $$ } from './site.js';

const form = $('[data-form]'), input = $('#q'), list = $('[data-list]');
if (form && list) {
  const rows = $$('[data-row]', list), addonRows = $$('[data-addon]', list), groups = $$('[data-group]', list);
  const count = $('[data-count]'), none = $('[data-none]'), noneQ = $('[data-none-q]');
  const cats = $$('[data-cats] a'), catSelect = $('[data-cat-select]'), sortSelect = $('[data-sort]');
  const clears = $$('[data-clear]');
  const total = rows.length;
  const state = { q: '', cat: '', sort: '' };
  const norm = (s) => s.toLowerCase().replace(/[\s\-+,()./:&]/g, '');
  const hl = $$('[data-hl]', list).map((n) => ({ n, text: n.textContent }));

  function mark(tokens) {
    for (const { n, text } of hl) {
      const row = n.closest('.trow');
      if (!tokens.length || row.hidden) { if (n.firstElementChild) n.textContent = text; continue; }
      const low = text.toLowerCase();
      let hit = null;
      for (const t of tokens) { const i = low.indexOf(t); if (i >= 0 && t.length > 1) { hit = [i, t.length]; break; } }
      if (!hit) { if (n.firstElementChild) n.textContent = text; continue; }
      n.textContent = '';
      const m = document.createElement('mark'); m.textContent = text.slice(hit[0], hit[0] + hit[1]);
      n.append(text.slice(0, hit[0]), m, text.slice(hit[0] + hit[1]));
    }
  }

  function apply(push = true) {
    const raw = state.q.trim().toLowerCase().split(/\s+/).filter(Boolean), tokens = raw.map(norm).filter(Boolean);
    let shown = 0;
    for (const r of rows) {
      const g = r.closest('[data-group]').dataset.group;
      const ok = (!state.cat || g === state.cat) && tokens.every((t) => r.dataset.s.includes(t));
      r.hidden = !ok; if (ok) shown++;
    }
    let addShown = 0;
    for (const r of addonRows) { const ok = !state.cat && tokens.every((t) => r.dataset.s.includes(t)); r.hidden = !ok; if (ok) addShown++; }
    for (const g of groups) g.hidden = !$$('.trow:not([hidden])', g).length;
    mark(raw);
    const filtered = tokens.length || state.cat;
    count.textContent = filtered ? `${shown} of ${total} analyses` : `${total} analyses`;
    none.hidden = shown + addShown > 0;
    if (!none.hidden) noneQ.textContent = state.q.trim();
    cats.forEach((a) => a.setAttribute('aria-current', String(a.dataset.cat === state.cat)));
    if (catSelect.value !== state.cat) catSelect.value = state.cat;
    clears.forEach((b) => { if (b.classList.contains('catalog__clear')) b.hidden = !state.q; });
    if (push) {
      const p = new URLSearchParams();
      if (state.q.trim()) p.set('q', state.q.trim()); if (state.cat) p.set('cat', state.cat); if (state.sort) p.set('sort', state.sort);
      history.replaceState(null, '', location.pathname + (p.toString() ? '?' + p : '') + (filtered ? '' : location.hash));
    }
  }

  function sort() {
    for (const g of groups) {
      const ul = $('.trows', g); if (!ul || g.dataset.group === 'addons') continue;
      const items = $$('[data-row]', ul);
      items.sort((a, b) => state.sort === 'name' ? a.dataset.name.localeCompare(b.dataset.name) : state.sort === 'price' ? (+a.dataset.price - +b.dataset.price) || (+a.dataset.i - +b.dataset.i) : +a.dataset.i - +b.dataset.i);
      items.forEach((li) => ul.appendChild(li));
    }
  }

  // keep the top of the list in view when a class is chosen from far down the page
  function toTop() {
    const bottom = Math.max($('[data-bar]').getBoundingClientRect().bottom, $('[data-sticky]').getBoundingClientRect().bottom), top = list.getBoundingClientRect().top;
    if (top < bottom - 4) window.scrollBy(0, top - bottom);
  }
  const setCat = (c) => { state.cat = c; if (c) { state.q = ''; input.value = ''; } apply(); toTop(); };

  input.addEventListener('input', () => { state.q = input.value; if (state.q.trim()) state.cat = ''; apply(); });
  form.addEventListener('submit', (e) => { e.preventDefault(); input.blur(); });
  cats.forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); setCat(a.dataset.cat); }));
  catSelect.addEventListener('change', () => setCat(catSelect.value));
  sortSelect.addEventListener('change', () => { state.sort = sortSelect.value; sort(); apply(); });
  clears.forEach((b) => b.addEventListener('click', () => { state.q = ''; input.value = ''; apply(); input.focus(); }));
  $$('[data-cat-link]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); setCat(a.dataset.catLink); }));
  document.addEventListener('keydown', (e) => { if (e.key === '/' && document.activeElement !== input && !/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName)) { e.preventDefault(); input.focus(); } });

  // start from the address: tests.html?q=tirz, ?cat=blind-screening, ?sort=price, or #retatrutide
  const p = new URLSearchParams(location.search);
  state.q = p.get('q') || ''; state.cat = groups.some((g) => g.dataset.group === p.get('cat')) ? p.get('cat') : '';
  state.sort = ['name', 'price'].includes(p.get('sort')) ? p.get('sort') : '';
  input.value = state.q; sortSelect.value = state.sort;
  if (state.sort) sort();
  apply(false);
}
