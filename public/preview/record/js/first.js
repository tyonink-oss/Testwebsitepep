// Runs before first paint. Marks script support and whether the home intro has played in this session.
(function () {
  var d = document.documentElement;
  d.classList.add('js');
  try {
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches && !sessionStorage.getItem('dp-intro')) d.classList.add('intro');
  } catch (e) { /* storage blocked: no intro, final state */ }
})();
