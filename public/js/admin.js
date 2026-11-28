/* Admin helpers. Every page works without this file; it adds confirmations, small conveniences and,
   in the report editor, the live preview, row tools and autosave. The server stays the source of truth. */
(function () {
  'use strict';
  var doc = document;
  var $$ = function (s, c) { return Array.prototype.slice.call((c || doc).querySelectorAll(s)); };
  doc.documentElement.classList.remove('no-js');

  // Destructive actions ask first: data-confirm on a form, a submit button or a link.
  doc.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('a[data-confirm], button[data-confirm]') : null;
    if (!el) return;
    if (!window.confirm(el.getAttribute('data-confirm'))) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  doc.addEventListener('submit', function (e) {
    var form = e.target;
    var msg = form.getAttribute && form.getAttribute('data-confirm');
    if (msg && !window.confirm(msg)) { e.preventDefault(); return; }
    // A form that signs or moves an order must not be sent twice by a double click.
    $$('button[data-once]', form).forEach(function (b) {
      if (b.classList.contains('is-busy')) { e.preventDefault(); return; }
      b.classList.add('is-busy'); b.setAttribute('aria-busy', 'true');
    });
  });
  window.addEventListener('pageshow', function () {
    $$('button.is-busy').forEach(function (b) { b.classList.remove('is-busy'); b.removeAttribute('aria-busy'); });
  });

  // Filters apply as soon as a select changes.
  $$('select[data-autosubmit]').forEach(function (s) {
    s.addEventListener('change', function () { if (s.form) s.form.submit(); });
  });

  // Flash messages can be dismissed.
  $$('[data-dismiss]').forEach(function (b) {
    b.addEventListener('click', function () { var box = b.closest('[data-flash]'); if (box) box.remove(); });
  });

  // On a narrow screen the nav row scrolls sideways: the current section is brought into view (the row only, never the
  // page), and an edge fades where more items are hidden (admin.css).
  var nav = doc.querySelector('.abar nav');
  if (nav) {
    var edges = function () {
      var hidden = nav.scrollWidth - nav.clientWidth;
      nav.classList.toggle('more-l', hidden > 1 && nav.scrollLeft > 1);
      nav.classList.toggle('more-r', hidden > 1 && nav.scrollLeft < hidden - 1);
    };
    var cur = nav.querySelector('a.on');
    if (cur && nav.scrollWidth > nav.clientWidth) {
      var a = cur.getBoundingClientRect(), n = nav.getBoundingClientRect();
      nav.scrollLeft += a.left - n.left - (n.width - a.width) / 2;
    }
    edges();
    nav.addEventListener('scroll', edges, { passive: true });
    window.addEventListener('resize', edges);
  }

  // A table wider than its box scrolls sideways; the same edge fade shows that more columns are hidden (admin.css).
  Array.prototype.forEach.call(doc.querySelectorAll('.scrollx'), function (box) {
    var fade = function () {
      var hidden = box.scrollWidth - box.clientWidth;
      box.classList.toggle('more-l', hidden > 1 && box.scrollLeft > 1);
      box.classList.toggle('more-r', hidden > 1 && box.scrollLeft < hidden - 1);
    };
    fade();
    box.addEventListener('scroll', fade, { passive: true });
    window.addEventListener('resize', fade);
  });

  // The account menu closes on a click elsewhere and on Escape.
  var menu = doc.querySelector('details.me');
  if (menu) {
    doc.addEventListener('click', function (e) { if (menu.open && !menu.contains(e.target)) menu.open = false; });
    doc.addEventListener('keydown', function (e) { if (e.key === 'Escape' && menu.open) { menu.open = false; menu.querySelector('summary').focus(); } });
  }

  // Copy buttons (payment amount, wallet address).
  $$('button[data-copy]').forEach(function (b) {
    var label = b.textContent;
    b.addEventListener('click', function () {
      var text = b.getAttribute('data-copy');
      var done = function () { b.classList.add('done'); b.textContent = 'Copied'; setTimeout(function () { b.classList.remove('done'); b.textContent = label; }, 1400); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () {});
      else {
        var t = doc.createElement('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
        doc.body.appendChild(t); t.select();
        try { doc.execCommand('copy'); done(); } catch (err) { /* clipboard not available */ }
        t.remove();
      }
    });
  });

  // Keyboard: "/" jumps to the search field of the page, Escape leaves it.
  doc.addEventListener('keydown', function (e) {
    var t = e.target, typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
      var s = doc.querySelector('[data-search]');
      if (s) { e.preventDefault(); s.focus(); s.select(); }
    } else if (e.key === 'Escape' && typing && t.hasAttribute('data-search')) t.blur();
  });

  // One-time codes: digits only.
  $$('input.code').forEach(function (i) {
    i.addEventListener('input', function () { i.value = i.value.replace(/\D/g, '').slice(0, 6); });
  });

  // ---- report editor ------------------------------------------------------------------------
  var form = doc.querySelector('form[data-editor]');
  var sheet = doc.getElementById('sheet');
  var rowsBox = doc.getElementById('rows');
  var tpl = doc.getElementById('row-tpl');
  if (!form || !sheet || !rowsBox || !tpl) return;

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function sheetDate(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    return m ? Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1] + ' ' + m[1] : '';
  }
  function setAll(key, value) {
    $$('[data-b="' + key + '"]', sheet).forEach(function (n) { n.textContent = value; });
    $$('[data-if="' + key + '"]', sheet).forEach(function (n) { n.hidden = !value; });
  }
  function field(name) { return form.elements[name] ? form.elements[name].value.trim() : ''; }

  // Plain fields: what is typed on the left appears in the report on the right.
  function bind(inp) {
    var key = inp.getAttribute('data-f'), v = inp.value.trim();
    if (inp.hasAttribute('data-date')) v = sheetDate(v) || '—';
    else if (!v && inp.hasAttribute('data-empty')) v = inp.getAttribute('data-empty');
    else if (v && inp.hasAttribute('data-prefix')) v = inp.getAttribute('data-prefix') + v;
    if (key === 'client' && !v) v = 'Private customer';
    if (key === 'sample' && !v) v = field('title');
    $$('[data-b="' + key + '"]', sheet).forEach(function (n) { n.textContent = v; });
    if (!inp.hasAttribute('data-date') && !inp.hasAttribute('data-empty')) $$('[data-if="' + key + '"]', sheet).forEach(function (n) { n.hidden = !inp.value.trim() || inp.value.trim() === n.getAttribute('data-same'); });
  }
  $$('[data-f]', form).forEach(function (inp) { inp.addEventListener('input', function () { bind(inp); if (inp.getAttribute('data-f') === 'title') { var s = form.elements.sample; if (s && !s.value.trim()) bind(s); } }); });

  // Result rows. The same rules as certs.summarise() on the server.
  var PURITY = /^\s*((rp-)?hplc\s+|uv\s+)?purity\b/i, CONTENT = /^\s*(content|quantity|amount|assay|concentration|potency)\b/i, IDENTITY = /^\s*identity\b/i, VALUE = /^(\d+(?:\.\d+)?)\s*(.*)$/;
  function headline(v) { var t = v.split(/,\s|;|\s\(/)[0].trim() || v.trim(); return t.length > 22 ? t.slice(0, 21).replace(/\s+\S*$/, '') + '…' : t; }
  function tile(rows, re) {
    var hit = rows.filter(function (r) { return re.test(r.test) && r.result; }).map(function (r) { return headline(r.result); });
    if (hit.length <= 1) return hit[0] || '';
    var parts = hit.map(function (v) { return VALUE.exec(v); });
    if (parts.every(function (m) { return m && m[2] === parts[0][2]; })) {
      var sorted = parts.map(function (m) { return m[1]; }).sort(function (a, b) { return Number(a) - Number(b); });
      var lo = sorted[0], hi = sorted[sorted.length - 1];
      return lo === hi ? hit[0] : lo + '–' + hi + (parts[0][2] ? ' ' + parts[0][2] : '');
    }
    return hit.length + ' values';
  }
  function readRows() {
    return $$('.rrow', rowsBox).map(function (row) {
      var f = $$('input', row), sel = row.querySelector('select');
      sel.className = sel.value.toLowerCase();
      return { test: f[0].value.trim(), method: f[1].value.trim(), result: f[2].value.trim(), specification: f[3].value.trim(), outcome: sel.value };
    }).filter(function (r) { return r.test || r.method || r.result || r.specification; });
  }
  function cell(cls, text) { var td = doc.createElement('td'); if (cls) td.className = cls; td.textContent = text; return td; }
  // A row is judged once its result is entered; before the first result the report has no verdict ("Pending"),
  // as certs.sheetView() shows a draft.
  var pv = sheet.closest('.pv');
  function render() {
    var rows = readRows();
    var body = sheet.querySelector('[data-rows]');
    body.textContent = '';
    var fails = 0, methods = [];
    var entered = rows.filter(function (r) { return r.result; });
    rows.forEach(function (r) {
      if (r.result && r.outcome === 'FAIL') fails++;
      if (r.method && methods.indexOf(r.method) < 0) methods.push(r.method);
      var tr = doc.createElement('tr'), out = doc.createElement('span'), last = doc.createElement('td');
      out.className = 'out' + (r.outcome === 'FAIL' ? ' fail' : r.outcome === 'INFO' ? ' info' : ''); out.textContent = r.outcome;
      if (r.result) last.appendChild(out);
      tr.appendChild(cell('', r.test)); tr.appendChild(cell('m', r.method)); tr.appendChild(cell('r', r.result)); tr.appendChild(cell('s', r.specification)); tr.appendChild(last);
      body.appendChild(tr);
    });
    if (!rows.length) { var none = doc.createElement('tr'), td = cell('', 'No results entered yet.'); none.className = 'none'; td.colSpan = 5; none.appendChild(td); body.appendChild(none); }
    var ok = fails === 0, purity = tile(rows, PURITY), content = tile(rows, CONTENT);
    var id = rows.filter(function (r) { return IDENTITY.test(r.test) && r.result; })[0];
    var identified = id ? id.result.split(',')[0].trim().slice(0, 32) : '';
    var pending = !entered.length;
    setAll('verdict_title', pending ? 'Pending' : ok ? 'PASS' : 'FAIL');
    var info = entered.filter(function (r) { return r.outcome === 'INFO'; }).length;
    setAll('verdict_text', pending ? 'No results entered yet.' : !ok ? fails + ' result' + (fails === 1 ? '' : 's') + ' outside specification.' : !info ? 'All results within specification.' : info === entered.length ? 'All results reported for information only; no specification applied.' : 'All specified results within specification; ' + info + ' reported for information only.');
    setAll('t_purity', purity); setAll('t_content', content); setAll('t_methods', methods.join(', '));
    $$('[data-b="t_identity"]', sheet).forEach(function (n) { n.textContent = identified; });
    $$('[data-if="t_identity"]', sheet).forEach(function (n) { n.hidden = !(identified && (!purity || !content)); });
    var v = sheet.querySelector('[data-verdict]'); if (v) v.classList.toggle('fail', !ok);
    if (pv) pv.classList.toggle('pending', pending);
    var c = doc.getElementById('count'), done = rows.length > 0 && entered.length === rows.length;
    var f = ', ' + fails + ' fail' + (fails === 1 ? '' : 's');
    if (c) {
      c.textContent = rows.length && pending ? 'No results entered yet' : !done && rows.length ? entered.length + ' of ' + rows.length + ' results entered' + f : rows.length + ' result' + (rows.length === 1 ? '' : 's') + f;
      var box = c.parentNode, svg = box.querySelector('svg');
      box.classList.toggle('wait', !done);
      if (svg) svg.innerHTML = done ? ICON.ok : ICON.wait;
    }
    checks(rows);
  }

  // What is still missing before the report can be published (the server checks again, and more).
  var ready = doc.querySelector('[data-check-ready]'), problemsBox = doc.querySelector('[data-problems]'), pubTitle = doc.querySelector('.pubcard b');
  var ICON = { ok: '<path d="M20 6 9 17l-5-5"/>', no: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', wait: '<circle cx="12" cy="12" r="10"/>' };
  function checks(rows) {
    var p = [];
    if (!field('title')) p.push('Enter the report title.');
    if (!rows.length) p.push('Add at least one result row.');
    rows.forEach(function (r, i) {
      if (!r.test) p.push('Result row ' + (i + 1) + ' has no test name.');
      else if (!r.result) p.push('Result row ' + (i + 1) + ' (' + r.test + ') has no result. Fill it in or remove the row.');
    });
    if (!field('d_analysed')) p.push('Enter the date of analysis.');
    if (!field('d_issued')) p.push('Enter the date of issue.');
    if (!field('analyst')) p.push('Enter who reviewed and released the report.');
    if (form.getAttribute('data-mode') === 'revise' && !field('change_note')) p.push('Describe what was corrected. The note is published with the new revision.');
    if (ready) {
      ready.classList.toggle('no', p.length > 0);
      var svg = ready.querySelector('svg'), label = ready.querySelector('span');
      if (svg) svg.innerHTML = p.length ? ICON.no : ICON.ok;
      if (label) label.textContent = p.length ? p.length + ' thing' + (p.length === 1 ? '' : 's') + ' to fill in before publishing' : 'All required fields filled';
    }
    if (pubTitle) pubTitle.textContent = p.length ? 'Not ready yet' : 'Ready to publish';
    if (!problemsBox && p.length && ready) {
      problemsBox = doc.createElement('ul'); problemsBox.className = 'help'; problemsBox.style.margin = '0'; problemsBox.style.paddingLeft = '18px';
      ready.parentNode.parentNode.insertBefore(problemsBox, ready.parentNode.nextSibling);
    }
    if (problemsBox) {
      problemsBox.textContent = '';
      p.slice(0, 4).concat(p.length > 4 ? ['and ' + (p.length - 4) + ' more'] : []).forEach(function (t) { var li = doc.createElement('li'); li.textContent = t; problemsBox.appendChild(li); });
      problemsBox.hidden = !p.length;
    }
  }

  function addRow(v) {
    var row = tpl.content.firstElementChild.cloneNode(true);
    var f = $$('input', row), sel = row.querySelector('select');
    if (v) { f[0].value = v[0] || ''; f[1].value = v[1] || ''; f[2].value = v[2] || ''; f[3].value = v[3] || ''; sel.value = v[4] || 'PASS'; }
    rowsBox.appendChild(row);
    return row;
  }
  rowsBox.addEventListener('input', function () { render(); dirty(); });
  rowsBox.addEventListener('change', function () { render(); dirty(); });
  rowsBox.addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var row = b.closest('.rrow'); if (!row) return;
    if (b.hasAttribute('data-del')) row.remove();
    else if (b.hasAttribute('data-up') && row.previousElementSibling) rowsBox.insertBefore(row, row.previousElementSibling);
    else if (b.hasAttribute('data-down') && row.nextElementSibling) rowsBox.insertBefore(row.nextElementSibling, row);
    else return;
    if (doc.body.contains(b)) b.focus();
    render(); dirty();
  });
  var addBtn = doc.getElementById('addrow');
  if (addBtn) addBtn.addEventListener('click', function (e) { e.preventDefault(); addRow().querySelector('input').focus(); render(); dirty(); });
  var presets = {};
  try { presets = JSON.parse(doc.getElementById('presets-data').textContent); } catch (err) { /* buttons then post to the server */ }
  $$('[data-preset]').forEach(function (b) {
    b.addEventListener('click', function (e) {
      var rows = presets[b.getAttribute('data-preset')];
      if (!rows) return;                                  // no data: let the server add the rows
      e.preventDefault();
      var first = null;
      rows.forEach(function (r) { var row = addRow(r); if (!first) first = row; });
      render(); dirty();
      if (first) { var target = $$('input', first).filter(function (i) { return !i.value; })[0] || first.querySelector('input'); target.focus(); }
    });
  });
  var trace = doc.getElementById('showtrace');
  if (trace) trace.addEventListener('change', function () { var t = sheet.querySelector('[data-trace]'); if (t) t.hidden = !trace.checked; });

  // Autosave: a few seconds after the last change the draft is stored on the server (without the file fields).
  var saved = doc.querySelector('[data-saved]'), timer = null, submitting = false, pending = false;
  function note(text, ok) {
    if (!saved) return;
    saved.textContent = '';
    if (ok) { var s = doc.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('class', 'ico'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '2'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = ICON.ok; saved.appendChild(s); }
    var span = doc.createElement('span'); span.textContent = text; saved.appendChild(span);
  }
  function payload() {
    var data = new FormData(form);
    ['trace_file', 'report_pdf', 'remove_trace', 'remove_report', 'action', 'preset'].forEach(function (k) { data.delete(k); });
    return data;
  }
  function autosave(keepalive) {
    timer = null;
    if (submitting || !window.fetch) return;
    pending = false;
    note('Saving…', false);
    fetch(form.getAttribute('data-autosave'), { method: 'POST', body: payload(), credentials: 'same-origin', keepalive: !!keepalive })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, body: j }; }); })
      .then(function (r) {
        if (r.body && r.body.saved_at) { var d = new Date(r.body.saved_at); note('Draft saved ' + d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC', true); }   // as the server writes it
        else note((r.body && r.body.errors && r.body.errors[0]) || 'Not saved. Press “Save draft”.', false);
      })
      .catch(function () { pending = true; note('Not saved yet: no connection. Press “Save draft”.', false); });
  }
  function dirty() {
    pending = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(autosave, 2500);
  }
  form.addEventListener('input', dirty);
  form.addEventListener('change', dirty);
  form.addEventListener('submit', function (e) {
    var by = e.submitter;
    // "Preview PDF" opens in a new tab: this page stays, so autosave keeps running.
    if (by && by.getAttribute('formtarget') === '_blank') return;
    submitting = true; if (timer) clearTimeout(timer);
  });
  window.addEventListener('pagehide', function () { if (pending && !submitting && timer) { clearTimeout(timer); autosave(true); } });

  $$('[data-f]', form).forEach(bind);
  render();
})();
