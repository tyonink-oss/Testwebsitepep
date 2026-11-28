/* Public report page. The page is complete without this file; it adds printing, copying the link and
   reading values off the chromatogram. */
(function () {
  'use strict';
  var doc = document;
  var more = doc.querySelector('.sh-more');

  // The folded part belongs to the printed report.
  var wasOpen = false;
  window.addEventListener('beforeprint', function () { if (more) { wasOpen = more.open; more.open = true; } });
  window.addEventListener('afterprint', function () { if (more) more.open = wasOpen; });
  Array.prototype.forEach.call(doc.querySelectorAll('[data-print]'), function (b) {
    b.hidden = false;
    b.addEventListener('click', function (e) { e.preventDefault(); window.print(); });
  });

  // Copy the address of this report. On a phone the button shows only its icon, so the link icon turns into a check
  // mark while it says "Copied"; a polite status message tells screen readers (the button's aria-label stays the same).
  var said = doc.createElement('span');
  said.setAttribute('role', 'status');
  said.style.cssText = 'position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0';
  Array.prototype.forEach.call(doc.querySelectorAll('[data-copy]'), function (a) {
    var label = a.querySelector('[data-copy-label]') || a;
    var text = label.textContent;
    var ico = a.querySelector('svg.ico'), shape = ico ? ico.innerHTML : '';
    if (!said.parentNode) doc.body.appendChild(said);
    a.addEventListener('click', function (e) {
      e.preventDefault();
      var url = a.getAttribute('data-copy');
      var done = function () {
        label.textContent = 'Copied'; a.classList.add('done');
        if (ico) ico.innerHTML = '<path d="M20 6 9 17l-5-5"/>';
        said.textContent = ''; setTimeout(function () { said.textContent = 'Link copied'; }, 60);
        clearTimeout(a._t);
        a._t = setTimeout(function () { label.textContent = text; a.classList.remove('done'); if (ico) ico.innerHTML = shape; said.textContent = ''; }, 2000);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, function () { window.prompt('Copy this link', url); });
      else {
        var t = doc.createElement('textarea'); t.value = url; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
        doc.body.appendChild(t); t.select();
        try { doc.execCommand('copy'); done(); } catch (err) { window.prompt('Copy this link', url); }
        t.remove();
      }
    });
  });

  // Chromatogram: move over the trace to read retention time and signal.
  var store = doc.getElementById('trace-data');
  var fig = doc.querySelector('.sheet [data-trace]');
  if (!store || !fig) return;
  var d;
  try { d = JSON.parse(store.textContent); } catch (err) { return; }
  var svg = fig.querySelector('svg');
  var caption = fig.querySelectorAll('figcaption .lbl')[1];
  if (!svg || !caption || !d.points || !d.points.length) return;
  var idle = caption.textContent;
  var NS = 'http://www.w3.org/2000/svg';
  var cross = doc.createElementNS(NS, 'line'); cross.setAttribute('class', 'cross'); cross.setAttribute('y1', d.pad.t); cross.setAttribute('y2', d.base); cross.style.display = 'none';
  var dot = doc.createElementNS(NS, 'circle'); dot.setAttribute('class', 'cdot'); dot.setAttribute('r', '3.5'); dot.style.display = 'none';
  svg.appendChild(cross); svg.appendChild(dot);
  var plotW = d.w - d.pad.l - d.pad.r, plotH = d.base - d.pad.t;
  function show(clientX) {
    var box = svg.getBoundingClientRect();
    var x = (clientX - box.left) / box.width * d.w;
    if (x < d.pad.l || x > d.w - d.pad.r) return hide();
    var lo = 0, hi = d.points.length - 1;
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (d.points[mid][0] < x) lo = mid; else hi = mid; }
    var p = Math.abs(d.points[lo][0] - x) < Math.abs(d.points[hi][0] - x) ? d.points[lo] : d.points[hi];
    var minutes = (p[0] - d.pad.l) / plotW * d.run;
    var pct = Math.max(0, (d.base - p[1]) / plotH * 108);
    cross.setAttribute('x1', p[0]); cross.setAttribute('x2', p[0]); cross.style.display = '';
    dot.setAttribute('cx', p[0]); dot.setAttribute('cy', p[1]); dot.style.display = '';
    caption.textContent = minutes.toFixed(2) + ' min · ' + pct.toFixed(1) + ' % of main peak';
  }
  function hide() { cross.style.display = 'none'; dot.style.display = 'none'; caption.textContent = idle; }
  svg.addEventListener('pointermove', function (e) { show(e.clientX); });
  svg.addEventListener('pointerdown', function (e) { show(e.clientX); });
  svg.addEventListener('pointerleave', hide);
})();
