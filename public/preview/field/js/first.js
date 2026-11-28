/* Runs before first paint. Marks that script is available and whether the one-time
   intro of this page should play (first visit in this session, motion allowed). */
(function () {
  var d = document.documentElement;
  d.classList.add('js');
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var key = 'dp-intro:' + location.pathname, seen = false;
  try { seen = sessionStorage.getItem(key) === '1'; sessionStorage.setItem(key, '1'); } catch (e) { /* storage unavailable: play it */ }
  if (!reduce && !seen) d.classList.add('intro');
})();
