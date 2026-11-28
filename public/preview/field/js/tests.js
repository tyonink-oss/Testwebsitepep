/*
 * Catalog. All 89 analyses are in the HTML; this script only filters and reorders them.
 *  - search by name, alias or CAS number as you type ("bpc157" finds BPC-157, "2381089" finds retatrutide)
 *  - class filter (list on desktop, select on phones), four orders
 *  - the address bar keeps the state (?q=, ?cat=, ?sort=), so the door on the home page can hand over a query
 * Nothing fades or slides: rows are simply there or not.
 */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
const escHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const input = $('#q'), count = $('[data-count]'), status = $('[data-status]');
const groupsEl = $('[data-groups]'), flat = $('[data-flat]'), empty = $('[data-empty]'), emptyQ = $('[data-empty-q]');
const sortSel = $('[data-sort]'), classSel = $('[data-class-select]'), classLinks = $$('[data-classes] a');
const groups = $$('[data-group]'), listHead = $('.list-head');
const catName = Object.fromEntries(classLinks.filter((a) => a.dataset.cat).map((a) => [a.dataset.cat, a.firstElementChild.textContent]));

const items = $$('[data-test]').map((li, i) => {
  const d = li.dataset;
  return {
    li, i, cat: d.cat, name: d.name, price: +d.price, home: li.parentNode,
    lname: d.name.toLowerCase(), laka: d.aka.toLowerCase(), cas: d.cas,
    hay: (d.name + ' ' + d.aka + ' ' + d.cas + ' ' + (catName[d.cat] || '') + ' ' + d.what).toLowerCase(),
    sq: squash(d.name + ' ' + d.aka) + ' ' + d.cas.replace(/\D/g, ''),
    fields: { name: $('[data-f="name"]', li), aka: $('[data-f="aka"]', li), cas: $('[data-f="cas"]', li) },
    orig: { name: d.name, aka: d.aka, cas: d.cas }
  };
});
const TOTAL = items.length;

const params = new URLSearchParams(location.search);
const st = { q: (params.get('q') || '').trim(), cat: params.get('cat') || '', sort: params.get('sort') || 'class' };
if (!catName[st.cat]) st.cat = '';
if (!['class', 'name', 'price-asc', 'price-desc'].includes(st.sort)) st.sort = 'class';
input.value = st.q;
sortSel.value = st.sort;

const rank = (it, q, tokens) => {
  if (it.lname.startsWith(q)) return 0;
  if (it.lname.includes(q)) return 1;
  if (it.laka.includes(q)) return 2;
  if (tokens.every((t) => it.sq.includes(squash(t)) && squash(t))) return 3;
  return 4;
};
const matches = (it, tokens) => tokens.every((t) => it.hay.includes(t) || (squash(t) && it.sq.includes(squash(t))));

const paintMarks = (it, q) => {
  for (const k of ['name', 'aka', 'cas']) {
    const el = it.fields[k];
    if (!el) continue;
    const text = it.orig[k], at = q ? text.toLowerCase().indexOf(q) : -1;
    if (at < 0) { if (el.firstElementChild) el.textContent = text; continue; }
    el.innerHTML = escHtml(text.slice(0, at)) + '<mark>' + escHtml(text.slice(at, at + q.length)) + '</mark>' + escHtml(text.slice(at + q.length));
  }
};

const plural = (n) => n + (n === 1 ? ' analysis' : ' analyses');

function apply(push) {
  const q = st.q.toLowerCase(), tokens = q.split(/\s+/).filter(Boolean);
  const grouped = !tokens.length && st.sort === 'class';
  const shown = items.filter((it) => (!st.cat || it.cat === st.cat) && (!tokens.length || matches(it, tokens)));

  if (grouped) {
    items.forEach((it) => { if (it.li.parentNode !== it.home) it.home.appendChild(it.li); });
    groups.forEach((g) => {
      const ul = $('ul', g);
      items.filter((it) => it.home === ul).forEach((it) => ul.appendChild(it.li));
      g.hidden = !!st.cat && g.dataset.group !== st.cat;
    });
    items.forEach((it) => { it.li.hidden = false; });
  } else {
    const order = shown.slice();
    if (tokens.length && st.sort === 'class') order.sort((a, b) => rank(a, q, tokens) - rank(b, q, tokens) || a.i - b.i);
    else if (st.sort === 'name') order.sort((a, b) => a.lname.localeCompare(b.lname));
    else if (st.sort === 'price-asc') order.sort((a, b) => a.price - b.price || a.lname.localeCompare(b.lname));
    else if (st.sort === 'price-desc') order.sort((a, b) => b.price - a.price || a.lname.localeCompare(b.lname));
    const set = new Set(order);
    items.forEach((it) => { it.li.hidden = !set.has(it); });
    order.forEach((it) => flat.appendChild(it.li));
  }
  groupsEl.hidden = !grouped;
  flat.hidden = grouped || !shown.length;
  items.forEach((it) => paintMarks(it, tokens.length === 1 ? q : ''));

  // words
  const where = st.cat ? ' in ' + catName[st.cat] : '';
  let line;
  if (tokens.length) line = shown.length ? plural(shown.length) + (shown.length === 1 ? ' matches ' : ' match ') + '“' + st.q + '”' + where : 'No analysis matches “' + st.q + '”' + where;
  else if (st.cat) line = plural(shown.length) + where;
  else line = 'All ' + TOTAL + ' analyses';
  const how = { class: tokens.length ? ', best match first' : ', by class', name: ', by name', 'price-asc': ', lowest price first', 'price-desc': ', highest price first' }[st.sort];
  status.textContent = shown.length ? line + (st.cat && !tokens.length && st.sort === 'class' ? '' : how) : line;
  count.textContent = tokens.length || st.cat ? line + '.' : TOTAL + ' analyses in ' + groups.length + ' classes.';
  empty.hidden = shown.length > 0;
  if (listHead) listHead.hidden = !shown.length;
  if (!shown.length) emptyQ.textContent = '“' + st.q + '”' + where;

  classLinks.forEach((a) => { if (a.dataset.cat === st.cat) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); });
  classSel.value = st.cat;

  const p = new URLSearchParams();
  if (st.q) p.set('q', st.q);
  if (st.cat) p.set('cat', st.cat);
  if (st.sort !== 'class') p.set('sort', st.sort);
  const url = location.pathname + (p.toString() ? '?' + p : '');
  if (push) history.pushState(null, '', url); else history.replaceState(null, '', url);
}

const toList = () => { const l = $('#list'); if (l.getBoundingClientRect().top < 0 || l.getBoundingClientRect().top > window.innerHeight * 0.7) l.scrollIntoView({ block: 'start' }); };
const setCat = (cat, opts) => { st.cat = cat; if (opts && opts.clear) { st.q = ''; input.value = ''; } apply(true); if (!opts || opts.scroll !== false) toList(); };

input.addEventListener('input', () => { st.q = input.value.trim(); st.cat = ''; apply(false); });
input.addEventListener('keydown', (e) => { if (e.key === 'Escape' && input.value) { input.value = ''; st.q = ''; apply(false); e.preventDefault(); } });
$('[data-finder]').addEventListener('submit', (e) => { e.preventDefault(); st.q = input.value.trim(); apply(true); toList(); if (window.matchMedia('(pointer: coarse)').matches) input.blur(); });
classLinks.forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); setCat(a.dataset.cat); }));
classSel.addEventListener('change', () => setCat(classSel.value, { scroll: false }));
sortSel.addEventListener('change', () => { st.sort = sortSel.value; apply(false); });
$$('[data-cat-link]').forEach((el) => el.addEventListener('click', (e) => { e.preventDefault(); setCat(el.dataset.catLink, { clear: true }); }));
$('[data-clear]').addEventListener('click', () => { input.value = ''; st.q = ''; st.cat = ''; apply(false); input.focus(); });
window.addEventListener('popstate', () => {
  const p = new URLSearchParams(location.search);
  st.q = (p.get('q') || '').trim(); st.cat = catName[p.get('cat')] ? p.get('cat') : ''; st.sort = p.get('sort') || 'class';
  input.value = st.q; sortSel.value = st.sort; apply(false);
});
// "/" jumps to the search field from anywhere on the page
document.addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  e.preventDefault();
  input.focus();
  input.select();
});

apply(false);
