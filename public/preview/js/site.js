// Mockup behaviour: reveal on scroll.
(function () {
  var root = document.documentElement; root.classList.add('js');
  document.addEventListener('DOMContentLoaded', function () {
    var els = document.querySelectorAll('[data-r]');
    if (!('IntersectionObserver' in window)) { els.forEach(function (e) { e.classList.add('in'); }); return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
    }, { rootMargin: '0px 0px -6% 0px' });
    els.forEach(function (e) { io.observe(e); });
  });
})();
