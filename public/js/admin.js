/* Admin console helpers. Every page works without this file; it adds confirmations and small conveniences. */
(function () {
  'use strict';
  var doc = document;
  var $$ = function (s, c) { return Array.prototype.slice.call((c || doc).querySelectorAll(s)); };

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
    // A form that signs or pays must not be sent twice by a double click.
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
})();
