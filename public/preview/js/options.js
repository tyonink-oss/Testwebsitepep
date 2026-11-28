// Mockup only: switch accent colour and line style, and remember the choice across pages.
(function () {
  var root = document.documentElement;
  var ACCENTS = [['sage', 'Green', '#3d8957'], ['pine', 'Pine', '#1f4d3f'], ['navy', 'Navy', '#1b2f5e'], ['slate', 'Slate', '#2f4858'], ['stone', 'Stone', '#6b5637'], ['mono', 'Black', '#0c0c0c']];
  var LINES = [['soft', 'Soft'], ['sharp', 'Sharp'], ['square', 'Square']];
  var q = new URLSearchParams(location.search);
  function read(k, d) { var v = q.get(k); if (v) return v; try { return localStorage.getItem('vd2-' + k) || d; } catch (e) { return d; } }
  function save(k, v) { try { localStorage.setItem('vd2-' + k, v); } catch (e) { /* storage unavailable: the choice lasts for this page */ } }
  var accent = read('accent', 'sage'), lines = read('lines', 'sharp');
  function applyLines(v) {
    document.querySelectorAll('link[rel="stylesheet"]').forEach(function (l) {
      var h = l.getAttribute('href'); if (!h) return;
      l.setAttribute('href', h.replace(/css\/(?:(?:soft|sharp|square)\/)?([a-z]+\.css)/, 'css/' + v + '/$1'));
    });
  }
  root.setAttribute('data-accent', accent); applyLines(lines);
  document.addEventListener('DOMContentLoaded', function () {
    if (q.get('bar') === '0') return;
    var bar = document.createElement('div'); bar.className = 'optbar';
    function group(label, items, cur, key, fn) {
      var s = document.createElement('span'); s.textContent = label; bar.appendChild(s);
      items.forEach(function (it) {
        var a = document.createElement('a'); a.href = '#'; if (it[2]) { var d = document.createElement('i'); d.style.background = it[2]; a.appendChild(d); }
        a.appendChild(document.createTextNode(it[1])); if (it[0] === cur) a.className = 'on';
        a.addEventListener('click', function (e) { e.preventDefault(); save(key, it[0]); fn(it[0]); bar.querySelectorAll('a[data-k="' + key + '"]').forEach(function (o) { o.className = ''; }); a.className = 'on'; });
        a.setAttribute('data-k', key); bar.appendChild(a);
      });
    }
    group('Colour', ACCENTS, accent, 'accent', function (v) { root.setAttribute('data-accent', v); });
    var sep = document.createElement('span'); sep.className = 'sep'; bar.appendChild(sep);
    group('Lines', LINES, lines, 'lines', applyLines);
    var sep2 = document.createElement('span'); sep2.className = 'sep'; bar.appendChild(sep2);
    var all = document.createElement('a'); all.href = 'screens.html'; all.textContent = 'All screens'; bar.appendChild(all);
    document.body.appendChild(bar);

    // The same choices as large buttons inside a page (the overview), for phones where a bottom bar hides behind the browser.
    document.querySelectorAll('[data-options]').forEach(function (box) {
      var key = box.getAttribute('data-options'), items = key === 'accent' ? ACCENTS : LINES;
      items.forEach(function (it) {
        var a = document.createElement('a'); a.href = '#'; a.setAttribute('data-ok', key);
        if (it[2]) { var d = document.createElement('i'); d.style.background = it[2]; a.appendChild(d); }
        a.appendChild(document.createTextNode(it[1]));
        if (it[0] === (key === 'accent' ? accent : lines)) a.className = 'on';
        a.addEventListener('click', function (e) {
          e.preventDefault(); save(key, it[0]);
          if (key === 'accent') { accent = it[0]; root.setAttribute('data-accent', it[0]); } else { lines = it[0]; applyLines(it[0]); }
          box.querySelectorAll('a').forEach(function (o) { o.className = ''; }); a.className = 'on';
          bar.querySelectorAll('a[data-k="' + key + '"]').forEach(function (o, i) { o.className = items[i] && items[i][0] === it[0] ? 'on' : ''; });
        });
        box.appendChild(a);
      });
    });
  });
})();
