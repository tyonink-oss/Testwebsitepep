/* Runs before first paint. Marks script as available and decides whether the home intro plays
   (once per session, never under reduced motion). No markup is hidden unless this file ran. */
(function () {
  var d = document.documentElement;
  d.classList.remove('no-js');
  d.classList.add('js');
  try {
    var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (d.hasAttribute('data-intro') && !reduce && !sessionStorage.getItem('dp-intro')) {
      d.classList.add('dp-intro');
      /* failsafe: if the module never arrives, show the rest state */
      window.__introFailsafe = window.setTimeout(function () { d.classList.add('dp-intro-done'); }, 6000);
    }
  } catch (e) { /* storage unavailable: no intro */ }
})();
