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
  var watched = $$('[data-reveal], .stat, .tiles, .stage, .gwrap');
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { io.unobserve(en.target); activate(en.target); } });
    }, { rootMargin: '0px 0px -6% 0px', threshold: 0.08 });
    watched.forEach(function (el) { io.observe(el); });
  } else watched.forEach(activate);

  // ---- gauge rings ----
  $$('[data-gauge]').forEach(function (g) {
    $$('[data-arc]', g).forEach(function (arc, i) {
      var r = parseFloat(arc.getAttribute('r')), c = 2 * Math.PI * r, frac = Math.max(0.004, Math.min(1, parseFloat(arc.getAttribute('data-arc')) || 0));
      arc.style.strokeDasharray = c; arc.style.strokeDashoffset = c;
      setTimeout(function () { arc.style.strokeDashoffset = c * (1 - frac); }, reduce ? 0 : 300 + i * 220);
    });
  });

  // ---- console chrome: UTC clock, scroll position marker ----
  var clock = $('[data-clock]');
  if (clock) {
    var tickClock = function () { var d = new Date(); clock.textContent = 'UTC ' + d.toISOString().slice(11, 19); };
    tickClock(); setInterval(tickClock, 1000);
  }
  var pos = $('[data-scrollpos]');
  if (pos) {
    var onScroll = function () {
      var max = doc.documentElement.scrollHeight - window.innerHeight, f = max > 0 ? window.scrollY / max : 0;
      pos.style.top = (f * (window.innerHeight - 2)) + 'px';
      pos.setAttribute('data-v', ('00' + Math.round(f * 100)).slice(-3));
    };
    window.addEventListener('scroll', onScroll, { passive: true }); window.addEventListener('resize', onScroll); onScroll();
  }

  // ---- decode effect on headings: characters resolve left to right ----
  var GLYPHS = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789/<>+=';
  function scramble(el) {
    var nodes = [], w = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT, null), n;
    while ((n = w.nextNode())) nodes.push({ node: n, text: n.nodeValue });
    var total = nodes.reduce(function (a, x) { return a + x.text.length; }, 0), t0 = null, dur = Math.min(1100, 380 + total * 26);
    function frame(t) {
      if (!t0) t0 = t;
      var k = Math.min(1, (t - t0) / dur), done = Math.floor(k * total), seen = 0;
      nodes.forEach(function (x) {
        var out = '';
        for (var i = 0; i < x.text.length; i++, seen++) {
          var ch = x.text[i];
          out += (seen < done || ch === ' ' || ch === ' ') ? ch : GLYPHS[(Math.random() * GLYPHS.length) | 0];
        }
        x.node.nodeValue = out;
      });
      if (k < 1) requestAnimationFrame(frame); else nodes.forEach(function (x) { x.node.nodeValue = x.text; });
    }
    requestAnimationFrame(frame);
  }
  if (!reduce) $$('[data-scramble]').forEach(function (el) {
    var delay = parseInt(el.getAttribute('data-delay') || '0', 10);
    el.style.visibility = 'hidden';
    setTimeout(function () { el.style.visibility = ''; scramble(el); }, 120 + delay);
  });

  // ---- verification log and fingerprint on the certificate ----
  var log = $('[data-bootlog]');
  if (log) {
    var lines = $$('.ln', log);
    lines.forEach(function (ln, i) { setTimeout(function () { ln.classList.add('on'); }, reduce ? 0 : 260 + i * 330); });
    var fin = $('[data-finger]'); if (fin) setTimeout(function () { fin.classList.add('on'); }, reduce ? 0 : 500);
  }

  // ---- hero: rotating wireframe vial with a scan plane ----
  var cv = $('[data-vial]');
  if (cv && cv.getContext) {
    var ctx = cv.getContext('2d'), dpr = Math.min(2, window.devicePixelRatio || 1), CW = 0, CH = 0, running = false, mx = 0, my = 0, tStart = performance.now();
    // lathe profile: [radius, height]
    var PROF = [[0, 0], [0.6, 0], [0.66, 0.07], [0.66, 1.5], [0.61, 1.68], [0.36, 1.86], [0.3, 1.92], [0.3, 2.04], [0.41, 2.06], [0.41, 2.28], [0.45, 2.28], [0.45, 2.44], [0, 2.44]];
    var SEG = 36, MID = 1.22, TAU = 6.2832;
    var size = function () { var r = cv.getBoundingClientRect(); CW = r.width; CH = r.height; cv.width = CW * dpr; cv.height = CH * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
    var proj = function (x, y, z, ay, ax, sc) {
      var x1 = x * Math.cos(ay) + z * Math.sin(ay), z1 = -x * Math.sin(ay) + z * Math.cos(ay);
      var y1 = y * Math.cos(ax) - z1 * Math.sin(ax), z2 = y * Math.sin(ax) + z1 * Math.cos(ax);
      var f = 5.2 / (5.2 + z2);
      return [CW * 0.5 + x1 * f * sc, CH * 0.52 - y1 * f * sc, z2];
    };
    var seg = function (a, b, col, alpha, lw) { ctx.globalAlpha = alpha; ctx.strokeStyle = col; ctx.lineWidth = lw || 1; ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); };
    var draw = function (now) {
      var t = (now - tStart) / 1000, ay = t * 0.42 + mx * 0.5, ax = -0.2 + my * 0.16, sc = Math.min(CW, CH) * 0.29;
      ctx.clearRect(0, 0, CW, CH);
      var i, j, a, b, ang, r, y;
      // measurement ring on the floor
      for (i = 0; i < 120; i++) {
        ang = i / 120 * TAU; var long = i % 10 === 0, r1 = 1.5, r2 = long ? 1.66 : 1.57;
        a = proj(Math.cos(ang) * r1, -MID, Math.sin(ang) * r1, ay * 0.35, ax, sc); b = proj(Math.cos(ang) * r2, -MID, Math.sin(ang) * r2, ay * 0.35, ax, sc);
        seg(a, b, '#40524e', long ? 0.9 : 0.5, 1);
      }
      // profile rings
      for (i = 1; i < PROF.length - 1; i++) {
        r = PROF[i][0]; y = PROF[i][1] - MID; var capPart = PROF[i][1] >= 2.05;
        for (j = 0; j < SEG; j++) {
          a = proj(Math.cos(j / SEG * TAU) * r, y, Math.sin(j / SEG * TAU) * r, ay, ax, sc);
          b = proj(Math.cos((j + 1) / SEG * TAU) * r, y, Math.sin((j + 1) / SEG * TAU) * r, ay, ax, sc);
          seg(a, b, capPart ? '#ff5a1f' : '#edf2ef', (a[2] < 0 ? 0.85 : 0.22), 1);
        }
      }
      // body rings for volume
      for (y = 0.22; y < 1.5; y += 0.16) for (j = 0; j < SEG; j++) {
        a = proj(Math.cos(j / SEG * TAU) * 0.66, y - MID, Math.sin(j / SEG * TAU) * 0.66, ay, ax, sc);
        b = proj(Math.cos((j + 1) / SEG * TAU) * 0.66, y - MID, Math.sin((j + 1) / SEG * TAU) * 0.66, ay, ax, sc);
        seg(a, b, '#6f807a', a[2] < 0 ? 0.42 : 0.1, 1);
      }
      // meridians
      for (j = 0; j < 12; j++) {
        ang = j / 12 * TAU;
        for (i = 1; i < PROF.length - 2; i++) {
          a = proj(Math.cos(ang) * PROF[i][0], PROF[i][1] - MID, Math.sin(ang) * PROF[i][0], ay, ax, sc);
          b = proj(Math.cos(ang) * PROF[i + 1][0], PROF[i + 1][1] - MID, Math.sin(ang) * PROF[i + 1][0], ay, ax, sc);
          seg(a, b, PROF[i][1] >= 2.05 ? '#ff5a1f' : '#edf2ef', a[2] < 0 ? 0.6 : 0.13, 1);
        }
      }
      // lyophilised cake: points near the bottom
      ctx.fillStyle = '#edf2ef';
      for (i = 0; i < 150; i++) {
        var rr = 0.6 * Math.sqrt(((i * 73) % 100) / 100), aa = i * 2.399, yy = 0.03 + ((i * 37) % 30) / 100 * (1 - rr * 0.6);
        a = proj(Math.cos(aa) * rr, yy - MID, Math.sin(aa) * rr, ay, ax, sc);
        ctx.globalAlpha = a[2] < 0 ? 0.75 : 0.3; ctx.fillRect(a[0], a[1], 1.6, 1.6);
      }
      // scan plane
      var sy = 0.1 + (Math.sin(t * 0.9) * 0.5 + 0.5) * 1.35, sr = 0.82;
      for (j = 0; j < 48; j++) {
        a = proj(Math.cos(j / 48 * TAU) * sr, sy - MID, Math.sin(j / 48 * TAU) * sr, ay, ax, sc);
        b = proj(Math.cos((j + 1) / 48 * TAU) * sr, sy - MID, Math.sin((j + 1) / 48 * TAU) * sr, ay, ax, sc);
        seg(a, b, '#ff5a1f', 0.95, 1.4);
      }
      a = proj(sr, sy - MID, 0, 0, ax, sc); b = [CW - 26, a[1]];
      seg(a, b, '#ff5a1f', 0.7, 1);
      ctx.globalAlpha = 1; ctx.fillStyle = '#ff5a1f'; ctx.font = '10px "Geist Mono", monospace'; ctx.textAlign = 'right';
      ctx.fillText('Z ' + (sy * 20).toFixed(1) + ' MM', CW - 26, a[1] - 7);
      // dimension line on the left
      a = proj(-1.05, -MID, 0, 0, ax, sc); b = proj(-1.05, 2.44 - MID, 0, 0, ax, sc);
      seg(a, b, '#6f807a', 0.9, 1); seg([a[0] - 6, a[1]], [a[0] + 6, a[1]], '#6f807a', 0.9, 1); seg([b[0] - 6, b[1]], [b[0] + 6, b[1]], '#6f807a', 0.9, 1);
      ctx.globalAlpha = 1; ctx.fillStyle = '#6f807a'; ctx.save(); ctx.translate(a[0] - 10, (a[1] + b[1]) / 2); ctx.rotate(-Math.PI / 2); ctx.textAlign = 'center'; ctx.fillText('H 48.8 MM', 0, 0); ctx.restore();
      ctx.globalAlpha = 1;
      if (running && !reduce) requestAnimationFrame(draw);
    };
    size(); window.addEventListener('resize', function () { size(); if (reduce || !running) draw(performance.now()); });
    cv.parentNode.addEventListener('pointermove', function (e) { var r = cv.getBoundingClientRect(); mx = (e.clientX - r.left) / r.width - 0.5; my = (e.clientY - r.top) / r.height - 0.5; });
    if ('IntersectionObserver' in window && !reduce) {
      new IntersectionObserver(function (es) { var vis = es[0].isIntersecting; if (vis && !running) { running = true; requestAnimationFrame(draw); } else if (!vis) running = false; }).observe(cv);
    } else draw(performance.now());
  }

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
