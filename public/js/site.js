/* Vialidated public site. Enhancement only: every page works without this file. */
(function () {
  'use strict';
  var doc = document, root = doc.documentElement;
  var $ = function (s, c) { return (c || doc).querySelector(s); };
  var $$ = function (s, c) { return Array.prototype.slice.call((c || doc).querySelectorAll(s)); };

  // ---- reveal on scroll ---------------------------------------------------------------------
  // Content that is already on screen stays as it is; what lies further down fades in when reached.
  var reveal = $$('[data-r]');
  var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if ('IntersectionObserver' in window && !calm) {
    var later = reveal.filter(function (el) {
      if (el.getBoundingClientRect().top < window.innerHeight) { el.classList.add('in'); return false; }
      return true;
    });
    root.classList.add('js');
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
    }, { rootMargin: '0px 0px -6% 0px' });
    later.forEach(function (el) { io.observe(el); });
  } else {
    reveal.forEach(function (el) { el.classList.add('in'); });
    root.classList.add('js');
  }

  // ---- mobile menu --------------------------------------------------------------------------
  var menu = $('[data-menu]'), mnav = $('#mnav');
  if (menu && mnav) {
    var openY = null;                                      // where the page stood once the open menu had settled
    var setMenu = function (open) {
      mnav.hidden = !open; menu.setAttribute('aria-expanded', String(open)); openY = null;
      // the taller header can make the browser shift the page to keep its place: start watching after that
      if (open) requestAnimationFrame(function () { requestAnimationFrame(function () { if (!mnav.hidden) openY = window.pageYOffset; }); });
    };
    menu.addEventListener('click', function () { setMenu(mnav.hidden); });
    // scrolling the page closes it (wheel, keys, touch, scroll bar); a menu taller than the screen scrolls inside itself
    window.addEventListener('scroll', function () { if (!mnav.hidden && openY !== null && Math.abs(window.pageYOffset - openY) > 24) setMenu(false); }, { passive: true });
    doc.addEventListener('wheel', function (e) { if (!mnav.hidden && !e.ctrlKey && !mnav.contains(e.target)) setMenu(false); }, { passive: true });
    doc.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !mnav.hidden) { setMenu(false); menu.focus(); } });
    // a tapped link (also one to a section of the same page) or a tap outside the menu closes it
    // (pointerdown as well as click: mobile Safari sends no click for taps on plain page content)
    mnav.addEventListener('click', function (e) { if (e.target.closest('a')) setMenu(false); });
    var outside = function (e) { if (!mnav.hidden && e.target.closest && !e.target.closest('#mnav, [data-menu]')) setMenu(false); };
    doc.addEventListener('pointerdown', outside);
    doc.addEventListener('click', outside);
  }

  // ---- placeholders that do not fit their field switch to their short form ----------------------
  var phs = $$('[data-ph-short]'), measure = phs.length && doc.createElement('canvas').getContext ? doc.createElement('canvas').getContext('2d') : null;
  if (measure) {
    var fitPh = function () {
      phs.forEach(function (input) {
        if (!input._ph) input._ph = input.placeholder;
        var cs = window.getComputedStyle(input);
        measure.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
        var room = input.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
        input.placeholder = measure.measureText(input._ph).width <= room ? input._ph : input.getAttribute('data-ph-short');
      });
    };
    fitPh();
    window.addEventListener('resize', fitPh);
    if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(fitPh);
  }

  // ---- "/" jumps to the search field ----------------------------------------------------------
  var search = $('[data-search]');
  if (search) {
    doc.addEventListener('keydown', function (e) {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      var t = e.target, tag = t && t.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
      e.preventDefault(); search.focus(); search.select();
    });
  }

  // ---- instant filter for the catalog and the public results ---------------------------------
  // The search form still works on its own: submitting it asks the server.
  $$('[data-filter]').forEach(function (input) {
    var list = $(input.getAttribute('data-filter'));
    if (!list) return;
    var rows = $$('[data-s]', list), count = $('[data-filter-count]'), empty = $('[data-filter-empty]');
    var apply = function () {
      var words = input.value.toLowerCase().split(/\s+/).filter(Boolean), shown = 0;
      rows.forEach(function (row) {
        var hay = row.getAttribute('data-s');
        var hit = words.every(function (w) { return hay.indexOf(w) !== -1; });
        row.hidden = !hit; if (hit) shown++;
      });
      if (count) count.textContent = shown + ' ' + (shown === 1 ? count.getAttribute('data-one') : count.getAttribute('data-many'));
      if (empty) empty.hidden = shown > 0;
      list.hidden = shown === 0;
    };
    input.addEventListener('input', apply);
    if (input.value) apply();
  });

  // ---- test page: running total of the test and its add-ons -----------------------------------
  $$('[data-test-form]').forEach(function (form) {
    var base = parseInt(form.getAttribute('data-base'), 10) || 0;
    var boxes = $$('input[name="addons"]', form), out = $('[data-total]', form), label = $('[data-total-label]', form), picked = $('[data-addon-count]', form);
    var by = function (slug) { return boxes.filter(function (b) { return b.value === slug; })[0]; };
    var money = function (c) { return '$' + Math.floor(c / 100).toLocaleString('en-US') + '.' + ('0' + (c % 100)).slice(-2); };
    var update = function () {
      var rush = by('rush'), sterility = by('sterility');          // rush cannot be combined with the 14-day sterility test
      if (rush && sterility) { if (sterility.checked) rush.checked = false; rush.disabled = sterility.checked; }
      var sum = base, n = 0;
      boxes.forEach(function (b) { if (b.checked) { sum += parseInt(b.getAttribute('data-price'), 10) || 0; n++; } });
      if (out) out.textContent = money(sum);
      if (label) label.textContent = 'Total for this sample';
      if (picked) picked.textContent = n + ' of ' + boxes.length + ' selected';
    };
    form.addEventListener('change', update);
    update();
  });

  // ---- checkout: "Place order" sends the form once ---------------------------------------------
  // The server accepts each checkout once anyway (a second submit opens the same order); this keeps a double click
  // from sending it twice and shows that the order is on its way. Without JavaScript the form posts as usual.
  $$('form[data-submit-once]').forEach(function (form) {
    var buttons = $$('button[type="submit"]', form), timer = 0;
    var reset = function () {
      form._sent = false; clearTimeout(timer);
      buttons.forEach(function (b) { if (b._html) { b.innerHTML = b._html; b._html = ''; b.disabled = false; b.removeAttribute('aria-busy'); } });
    };
    form.addEventListener('submit', function (e) {
      if (form._sent) { e.preventDefault(); return; }
      form._sent = true;
      buttons.forEach(function (b) {
        if (b.disabled) return;
        b._html = b.innerHTML;
        b.textContent = b.getAttribute('data-busy') || b.textContent;
        b.setAttribute('aria-busy', 'true');
        b.disabled = true;
      });
      timer = setTimeout(reset, 20000);                    // a request that never comes back: the button works again
    });
    window.addEventListener('pageshow', function (e) { if (e.persisted) reset(); });   // back to a page kept in memory
  });

  // ---- a form sent back with errors: its summary takes focus, and each of its links goes to the field ----------
  var errsum = $('[data-errsum]');
  if (errsum) {
    errsum.focus();
    errsum.addEventListener('click', function (e) {
      var a = e.target.closest ? e.target.closest('a[href^="#"]') : null;
      var t = a && doc.getElementById(a.getAttribute('href').slice(1));
      if (!t) return;
      e.preventDefault();
      var field = /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) ? t : ($('input:checked', t) || $('input', t) || t);
      (field.closest('label') || t).scrollIntoView({ block: 'center' });
      field.focus({ preventScroll: true });
    });
  }

  // ---- copy buttons ---------------------------------------------------------------------------
  function legacyCopy(text) {
    var ta = doc.createElement('textarea'), ok = false;
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    doc.body.appendChild(ta); ta.select();
    try { ok = doc.execCommand('copy'); } catch (err) { ok = false; }
    doc.body.removeChild(ta);
    return ok;
  }
  function copyText(text) {
    var old = function () { return legacyCopy(text) ? Promise.resolve() : Promise.reject(new Error('copy failed')); };
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).catch(old);
    return old();
  }
  doc.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-copy]') : null;
    if (!b) return;
    e.preventDefault();
    var label = $('[data-copy-label]', b) || (b.children.length ? null : b), was = label ? label.textContent : '';
    var say = function (text, ok) {
      b.classList.toggle('ok', ok);
      if (label) label.textContent = text;
      clearTimeout(b._t); b._t = setTimeout(function () { if (label) label.textContent = was; b.classList.remove('ok'); }, 1800);
    };
    copyText(b.getAttribute('data-copy')).then(function () { say('Copied', true); }, function () { say('Select and copy', false); });
  });

  // ---- order page: reload when the status changes ---------------------------------------------
  var live = $('[data-order-status]');
  if (live && window.fetch) {
    var status = live.getAttribute('data-order-status'), url = live.getAttribute('data-status-url');
    var settled = ['certificate_issued', 'cancelled', 'refunded'].indexOf(status) !== -1;
    var poll = function () {
      if (doc.hidden) return;
      fetch(url, { headers: { accept: 'application/json' }, cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) { if (d && d.status && d.status !== status) window.location.reload(); })
        .catch(function () { /* offline: try again on the next tick */ });
    };
    if (!settled && url) {
      setInterval(poll, 20000);
      doc.addEventListener('visibilitychange', function () { if (!doc.hidden) poll(); });
    }
  }

  // ---- flash message --------------------------------------------------------------------------
  var flash = $('[data-flash]');
  if (flash) {
    var close = function () { flash.style.transition = 'opacity .4s'; flash.style.opacity = '0'; setTimeout(function () { flash.remove(); }, 450); };
    flash.addEventListener('click', close);
    setTimeout(close, 6000);
  }
})();
