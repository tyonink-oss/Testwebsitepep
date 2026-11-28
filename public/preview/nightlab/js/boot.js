// Runs before first paint. Marks that script is available and whether the home intro has already been
// seen in this session, so later visits open in the rest state.
(function () {
  var d = document.documentElement;
  d.classList.add('js');
  try { if (sessionStorage.getItem('intro') === '1') d.classList.add('intro-done'); } catch (e) {}
  if (/[?&]rest=1/.test(location.search)) d.classList.add('intro-done');
})();
