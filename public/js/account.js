// Small enhancements for the account pages. Everything works without this file.
(function () {
  'use strict';
  var doc = document;

  // Greeting by the visitor's own clock (the server only knows UTC).
  var greet = doc.querySelector('[data-greeting]');
  if (greet) {
    var h = new Date().getHours();
    greet.textContent = h >= 5 && h < 12 ? 'Good morning' : h >= 12 && h < 18 ? 'Good afternoon' : 'Good evening';
  }

  // Show / hide for password fields.
  Array.prototype.forEach.call(doc.querySelectorAll('[data-pw-toggle]'), function (btn) {
    var input = doc.getElementById(btn.getAttribute('aria-controls'));
    if (!input) return;
    btn.hidden = false;
    btn.setAttribute('aria-pressed', 'false');
    btn.addEventListener('click', function () {
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Hide' : 'Show';
      btn.setAttribute('aria-pressed', show ? 'true' : 'false');
    });
  });

  // On small screens the account navigation scrolls sideways: bring the current section fully into view, measured
  // against the row itself, and leave the row where it is when the section is already visible.
  var on = doc.querySelector('.anav .on');
  if (on && on.parentNode.scrollWidth > on.parentNode.clientWidth) {
    var nav = on.parentNode, from = on.getBoundingClientRect().left - nav.getBoundingClientRect().left - nav.clientLeft + nav.scrollLeft, to = from + on.offsetWidth;
    if (from < nav.scrollLeft) nav.scrollLeft = Math.max(0, from - 16);
    else if (to > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = to - nav.clientWidth + 16;
  }
})();
