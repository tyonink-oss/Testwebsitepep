import './site.js';

// The catalog filters as you type. The list is in the HTML; this only hides and reorders it.
const $ = (s, r = document) => r.querySelector(s);
const rows = [...document.querySelectorAll('.trow')];
const groups = [...document.querySelectorAll('.tgroup')];
const form = $('.tests-search'), q = $('#q'), cat = $('#category'), sort = $('#sort');
const count = $('[data-count]'), empty = $('[data-empty]'), emptyQ = $('[data-empty-q]'), flat = $('[data-flat]'), grouped = $('[data-groups]');
const links = [...document.querySelectorAll('.tclasses a[data-cat], .tempty a[data-cat]')];
const total = rows.length;
const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
const catName = (slug) => { const o = [...cat.options].find((x) => x.value === slug); return o ? o.textContent.replace(/\s*\(\d+\)$/, '') : ''; };

rows.forEach((r) => { r._hay = r.dataset.hay; r._sq = squash(r.dataset.hay); });
groups.forEach((g) => { g._rows = rows.filter((r) => r.parentNode === g); });

const by = {
  name: (a, b) => a.dataset.name.localeCompare(b.dataset.name, 'en', { numeric: true }),
  price: (a, b) => a.dataset.price - b.dataset.price || a.dataset.name.localeCompare(b.dataset.name),
  'price-desc': (a, b) => b.dataset.price - a.dataset.price || a.dataset.name.localeCompare(b.dataset.name),
};

function apply(writeUrl = true) {
  const term = q.value.trim().toLowerCase(), sq = squash(term), c = cat.value, s = sort.value;
  let n = 0;
  for (const r of rows) {
    const ok = (!c || r.dataset.cat === c) && (!term || r._hay.includes(term) || (sq.length > 1 && r._sq.includes(sq)));
    r.hidden = !ok; if (ok) n++;
  }
  if (s && by[s]) {
    flat.replaceChildren(...[...rows].sort(by[s]));
    flat.hidden = false; grouped.hidden = true;
  } else {
    if (!flat.hidden) groups.forEach((g) => g.append(...g._rows));
    flat.hidden = true; grouped.hidden = false;
    groups.forEach((g) => { g.hidden = !g._rows.some((r) => !r.hidden); });
  }
  const shown = q.value.trim();
  count.textContent = n === total ? `${total} analyses` : `${n} of ${total} analyses` + (shown ? ` for “${shown}”` : '') + (c ? ` in ${catName(c)}` : '');
  empty.hidden = n > 0; if (!n) emptyQ.textContent = shown ? `“${shown}”` : 'this selection';
  for (const a of links) if (a.closest('.tclasses li')) a.setAttribute('aria-current', String(a.dataset.cat === c));
  if (writeUrl) {
    const p = new URLSearchParams(); if (shown) p.set('q', shown); if (c) p.set('category', c); if (s) p.set('sort', s);
    history.replaceState(null, '', location.pathname + (p.size ? '?' + p : '') + (n === total ? location.hash : ''));
  }
}

q.addEventListener('input', () => apply());
cat.addEventListener('change', () => apply());
sort.addEventListener('change', () => apply());
form.addEventListener('submit', (e) => { e.preventDefault(); apply(); q.blur(); });
for (const a of links) a.addEventListener('click', (e) => { e.preventDefault(); cat.value = a.dataset.cat; if (a.closest('.tempty')) q.value = ''; apply(); });
$('[data-reset]').addEventListener('click', () => { q.value = ''; cat.value = ''; apply(); q.focus(); });
document.addEventListener('keydown', (e) => { if (e.key === '/' && !/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName)) { e.preventDefault(); q.focus(); } });

// state from the address: ?q= ?category= ?sort= and #slug (a row opened from the home page)
const p = new URLSearchParams(location.search);
q.value = p.get('q') || ''; cat.value = p.get('category') || ''; sort.value = p.get('sort') || '';
if (cat.selectedIndex < 0) cat.value = '';
apply(false);
const target = location.hash && document.getElementById(location.hash.slice(1));
if (target && target.matches('.trow')) { target.open = true; target.scrollIntoView({ block: 'start' }); }
