(function () {
  document.documentElement.classList.add('js');
  var els = Array.prototype.slice.call(document.querySelectorAll('[data-r]'));
  if (!('IntersectionObserver' in window)) { els.forEach(function (e) { e.classList.add('in'); }); return; }
  var io = new IntersectionObserver(function (es) { es.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } }); }, { rootMargin: '0px 0px -6% 0px', threshold: 0.08 });
  els.forEach(function (e) { io.observe(e); });
})();
