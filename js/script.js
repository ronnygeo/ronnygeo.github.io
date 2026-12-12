(function () {
  'use strict';

  // Menu on small screens.
  var menu = document.getElementById('menu');
  var toggle = document.getElementById('menu-toggle');
  function setMenu(open) {
    menu.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', String(open));
  }
  toggle.addEventListener('click', function () { setMenu(!menu.classList.contains('open')); });
  menu.addEventListener('click', function () { setMenu(false); });

  // Photo viewer.
  var viewer = document.getElementById('viewer');
  document.querySelectorAll('#photos button').forEach(function (button) {
    button.addEventListener('click', function () {
      var photo = button.querySelector('img');
      var large = viewer.querySelector('img');
      large.src = photo.src;
      large.alt = photo.alt;
      viewer.querySelector('p').textContent = button.dataset.caption;
      viewer.showModal();
    });
  });
  viewer.addEventListener('click', function (event) {
    if (event.target === viewer || event.target.id === 'viewer-close') viewer.close();
  });

  // Typed roles in the header.
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  var role = document.getElementById('role');
  var words = ['AI', 'AGENTS', 'APPS', 'HARDWARE', 'VISION', 'NLP', 'DATA', 'ANALYTICS', 'WEB', 'SOFTWARE', 'ENGINEERING'];
  var word = 0, length = words[0].length, deleting = true;
  function step() {
    length += deleting ? -1 : 1;
    role.textContent = words[word].slice(0, length);
    var wait = deleting ? 70 : 130;
    if (deleting && length === 0) { deleting = false; word = (word + 1) % words.length; }
    else if (!deleting && length === words[word].length) { deleting = true; wait = 1200; }
    setTimeout(step, wait);
  }
  setTimeout(step, 1200);
})();
