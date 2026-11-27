/* Progressive enhancement only: every page works without this file. */
(function () {
  'use strict';
  var doc = document, root = doc.documentElement;
  root.classList.add('js');
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var $ = function (s, c) { return (c || doc).querySelector(s); };
  var $$ = function (s, c) { return Array.prototype.slice.call((c || doc).querySelectorAll(s)); };

  // ---- reveal on scroll, count-ups, bars, drawn lines ----
  function countUp(el) {
    var target = parseFloat(el.getAttribute('data-count')) || 0, dec = parseInt(el.getAttribute('data-decimals') || '0', 10);
    if (reduce) { el.textContent = target.toFixed(dec); return; }
    var t0 = null, dur = 1500;
    function frame(t) {
      if (!t0) t0 = t;
      var k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 4);
      el.textContent = (target * e).toFixed(dec);
      if (k < 1) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }
  function drawPath(p, dur) {
    var len = p.getTotalLength();
    p.style.strokeDasharray = len; p.style.strokeDashoffset = len;
    p.getBoundingClientRect();
    p.style.transition = 'stroke-dashoffset ' + (dur || 1600) + 'ms cubic-bezier(.45,0,.2,1)';
    p.style.strokeDashoffset = 0;
    setTimeout(function () { p.style.strokeDasharray = ''; p.style.transition = ''; }, (dur || 1600) + 80);
  }
  function activate(el) {
    el.classList.add('in');
    $$('[data-count]', el).concat(el.matches('[data-count]') ? [el] : []).forEach(countUp);
    $$('[data-w]', el).forEach(function (b) { b.style.width = Math.max(0, Math.min(100, parseFloat(b.getAttribute('data-w')))) + '%'; });
    if (!reduce) $$('[data-draw]', el).forEach(function (p) { drawPath(p, 1400); });
  }
  var watched = $$('[data-reveal], .stat, .tiles, .gauge, .hero-art');
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { io.unobserve(en.target); activate(en.target); } });
    }, { rootMargin: '0px 0px -6% 0px', threshold: 0.08 });
    watched.forEach(function (el) { io.observe(el); });
  } else watched.forEach(activate);

  // ---- purity gauge ----
  $$('[data-gauge]').forEach(function (g) {
    var v = parseFloat(g.getAttribute('data-gauge')), min = parseFloat(g.getAttribute('data-min') || '95');
    var arc = $('.arc', g), c = 2 * Math.PI * 78, frac = Math.max(0.02, Math.min(1, (v - min) / (100 - min)));
    setTimeout(function () { arc.style.strokeDashoffset = c * (1 - frac); }, reduce ? 0 : 250);
  });

  // ---- flash toast ----
  var flash = $('[data-flash]');
  if (flash) setTimeout(function () { flash.classList.add('out'); setTimeout(function () { flash.remove(); }, 400); }, 4200);
  function toast(text, type) {
    var old = $('.flash'); if (old) old.remove();
    var el = doc.createElement('div'); el.className = 'flash ' + (type || 'ok'); el.setAttribute('role', 'status'); el.textContent = text;
    doc.body.appendChild(el);
    setTimeout(function () { el.classList.add('out'); setTimeout(function () { el.remove(); }, 400); }, 3200);
  }

  // ---- menu, auto-submit, table filter ----
  var menu = $('[data-menu]');
  if (menu) menu.addEventListener('click', function () { var open = $('#nav').classList.toggle('open'); menu.setAttribute('aria-expanded', String(open)); });
  $$('[data-autosubmit]').forEach(function (el) { el.addEventListener('change', function () { el.form.submit(); }); });
  $$('[data-filter]').forEach(function (inp) {
    inp.addEventListener('input', function () {
      var q = inp.value.trim().toLowerCase();
      $$(inp.getAttribute('data-filter')).forEach(function (row) { row.hidden = q && row.textContent.toLowerCase().indexOf(q) === -1; });
    });
  });

  // ---- quantity steppers ----
  $$('[data-qty]').forEach(function (box) {
    var input = $('input[type=number]', box);
    $$('button[data-step]', box).forEach(function (b) {
      b.addEventListener('click', function () {
        var min = parseInt(input.min || '0', 10), max = parseInt(input.max || '50', 10);
        input.value = Math.max(min, Math.min(max, (parseInt(input.value, 10) || 0) + parseInt(b.getAttribute('data-step'), 10)));
        if (box.hasAttribute('data-autosubmit-qty')) box.submit();
      });
    });
    if (box.hasAttribute('data-autosubmit-qty')) input.addEventListener('change', function () { box.submit(); });
  });

  // ---- product page: size selection, gallery, add to cart without a reload ----
  var addForm = $('[data-add-form]');
  if (addForm) {
    var price = $('[data-price]', addForm), stock = $('[data-stock]', addForm), sku = $('[data-sku]', addForm), qty = $('input[name=qty]', addForm);
    var sync = function () {
      var r = $('input[name=variant_id]:checked', addForm); if (!r) return;
      price.textContent = r.getAttribute('data-price'); sku.textContent = r.getAttribute('data-sku');
      var n = parseInt(r.getAttribute('data-stock'), 10);
      stock.textContent = n > 12 ? 'In stock' : n > 0 ? 'Only ' + n + ' left' : 'Out of stock';
      qty.max = Math.max(1, Math.min(50, n)); if (parseInt(qty.value, 10) > n) qty.value = Math.max(1, n);
    };
    $$('input[name=variant_id]', addForm).forEach(function (r) { r.addEventListener('change', sync); }); sync();
    addForm.addEventListener('submit', function (ev) {
      if (!window.fetch) return;
      ev.preventDefault();
      var btn = $('button[type=submit]', addForm); btn.disabled = true;
      fetch('/cart/add', { method: 'POST', headers: { 'Accept': 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(new FormData(addForm)).toString(), credentials: 'same-origin' })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          toast(d.message, d.ok ? 'ok' : 'error');
          if (d.ok) $$('[data-cart-count]').forEach(function (c) { c.textContent = d.count; c.classList.add('bump'); setTimeout(function () { c.classList.remove('bump'); }, 500); });
        })
        .catch(function () { addForm.submit(); })
        .then(function () { btn.disabled = false; });
    });
  }
  $$('[data-gallery]').forEach(function (g) {
    var main = $('[data-gallery-main]', g);
    $$('.thumbs button', g).forEach(function (b) {
      b.addEventListener('click', function () {
        $$('.thumbs button', g).forEach(function (o) { o.setAttribute('aria-pressed', String(o === b)); });
        main.style.opacity = 0; setTimeout(function () { main.src = b.getAttribute('data-src'); main.style.opacity = 1; }, 160);
      });
    });
  });

  // ---- copy buttons ----
  $$('[data-copy]').forEach(function (b) {
    b.addEventListener('click', function () {
      var text = b.getAttribute('data-copy'), label = b.textContent;
      var done = function () { b.textContent = 'Copied'; b.classList.add('done'); setTimeout(function () { b.textContent = label; b.classList.remove('done'); }, 1600); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () {});
      else { var t = doc.createElement('textarea'); t.value = text; doc.body.appendChild(t); t.select(); try { doc.execCommand('copy'); done(); } catch (e) { /* no clipboard */ } t.remove(); }
    });
  });

  // ---- order page: follow the status ----
  var ord = $('[data-order-status]');
  if (ord && ord.getAttribute('data-order-status') === 'pending' && window.fetch) {
    var timer = setInterval(function () {
      if (doc.hidden) return;
      fetch(ord.getAttribute('data-status-url'), { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
        if (d.status && d.status !== 'pending') { clearInterval(timer); location.reload(); }
      }).catch(function () {});
    }, 20000);
  }

  // ---- chromatogram viewer ----
  var plot = $('[data-chrom]'), dataEl = $('#chrom-data');
  if (plot && dataEl) {
    var D = JSON.parse(dataEl.textContent), svg = $('svg', plot), trace = $('[data-trace]', plot), area = $('[data-area]', plot);
    var cross = $('[data-cross]', plot), dot = $('[data-dot]', plot), ygrid = $('[data-ygrid]', plot);
    var rtEl = $('[data-rt]', plot), sigEl = $('[data-sig]', plot), areaEl = $('[data-area-pct]', plot);
    var zoom = 1, pad = D.pad, W = D.w, H = D.h, plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b, floor = H - pad.b;
    var X = function (t) { return pad.l + t / D.run * plotW; };
    var Y = function (v) { var top = D.top / zoom; return floor - (Math.max(v, -20 / zoom) + 20 / zoom) / (top + 20 / zoom) * plotH; };
    function build() {
      var d = '', i, p;
      for (i = 0; i < D.points.length; i++) { p = D.points[i]; d += (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1); }
      trace.setAttribute('d', d);
      area.setAttribute('d', d + 'L' + X(D.run).toFixed(1) + ' ' + floor + 'L' + pad.l + ' ' + floor + 'Z');
      var g = '', n = 4, top = D.top / zoom;
      for (i = 0; i <= n; i++) {
        var v = top * i / n, y = Y(v).toFixed(1);
        g += '<line class="gl" x1="' + pad.l + '" x2="' + (W - pad.r) + '" y1="' + y + '" y2="' + y + '"/><text x="' + (pad.l - 8) + '" y="' + (parseFloat(y) + 4) + '" text-anchor="end">' + (top >= 100 ? Math.round(v) : v.toFixed(1)) + '</text>';
      }
      ygrid.innerHTML = g;
    }
    build();
    var started = false;
    function start() {
      if (started) return; started = true;
      if (reduce) { plot.classList.add('drawn'); return; }
      plot.classList.add('drawing'); drawPath(trace, 2100);
      setTimeout(function () { plot.classList.add('drawn'); plot.classList.remove('drawing'); }, 1500);
    }
    if ('IntersectionObserver' in window) { var cio = new IntersectionObserver(function (es) { if (es[0].isIntersecting) { cio.disconnect(); start(); } }, { threshold: 0.3 }); cio.observe(plot); } else start();
    $$('[data-zoom]').forEach(function (b) {
      b.addEventListener('click', function () {
        zoom = parseFloat(b.getAttribute('data-zoom'));
        $$('[data-zoom]').forEach(function (o) { o.setAttribute('aria-pressed', String(o === b)); });
        build();
      });
    });
    function at(clientX) {
      var r = svg.getBoundingClientRect(), x = (clientX - r.left) / r.width * W;
      var t = Math.max(0, Math.min(D.run, (x - pad.l) / plotW * D.run));
      var i = Math.max(0, Math.min(D.points.length - 1, Math.round(t / D.run * (D.points.length - 1)))), p = D.points[i];
      var px = X(p[0]), py = Math.max(pad.t, Y(p[1]));
      cross.setAttribute('x1', px); cross.setAttribute('x2', px); dot.setAttribute('cx', px); dot.setAttribute('cy', py);
      rtEl.textContent = p[0].toFixed(2) + ' min'; sigEl.textContent = p[1].toFixed(1) + ' mAU';
      var near = null; D.peaks.forEach(function (k) { if (Math.abs(k.rt - p[0]) <= 0.3 && (!near || Math.abs(k.rt - p[0]) < Math.abs(near.rt - p[0]))) near = k; });
      areaEl.textContent = near ? near.area_pct.toFixed(2) + ' %' : '—';
      plot.classList.add('hover');
    }
    plot.addEventListener('pointermove', function (e) { at(e.clientX); });
    plot.addEventListener('pointerdown', function (e) { at(e.clientX); });
    plot.addEventListener('pointerleave', function () { plot.classList.remove('hover'); });
  }
})();
