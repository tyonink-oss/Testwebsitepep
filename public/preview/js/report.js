// Report page: open the folded details before printing, and wire the print button.
(function () {
  var more = document.querySelector('.sh-more');
  window.addEventListener('beforeprint', function () { if (more) more.open = true; });
  document.querySelectorAll('[data-print]').forEach(function (b) { b.addEventListener('click', function (e) { e.preventDefault(); window.print(); }); });
})();
