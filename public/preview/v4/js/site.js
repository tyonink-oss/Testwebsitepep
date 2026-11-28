// Mockup behaviour: colourway via ?theme=, reveal on scroll, theme switcher links keep the page.
(function () {
  var root = document.documentElement;
  var q = new URLSearchParams(location.search).get('theme');
  var saved = null;
  try { saved = sessionStorage.getItem('theme'); } catch (e) { /* storage not available */ }
  var theme = q || saved || root.getAttribute('data-theme') || 'cobalt';
  root.setAttribute('data-theme', theme);
  try { sessionStorage.setItem('theme', theme); } catch (e) { /* storage not available */ }
  root.classList.add('js');

  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('[data-set-theme]').forEach(function (el) {
      if (el.getAttribute('data-set-theme') === theme) el.classList.add('on');
      el.addEventListener('click', function (ev) {
        ev.preventDefault();
        var t = el.getAttribute('data-set-theme');
        root.setAttribute('data-theme', t);
        try { sessionStorage.setItem('theme', t); } catch (e) { /* storage not available */ }
        document.querySelectorAll('[data-set-theme]').forEach(function (o) { o.classList.toggle('on', o === el); });
      });
    });
    var els = document.querySelectorAll('[data-r]');
    if (!('IntersectionObserver' in window)) { els.forEach(function (e) { e.classList.add('in'); }); return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
    }, { rootMargin: '0px 0px -8% 0px' });
    els.forEach(function (e) { io.observe(e); });
  });
})();
