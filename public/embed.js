/* FACT. embed — put debates on any page.
 *
 *   <div data-fact-space="leaders"></div>
 *   <script src="https://YOUR-FACT-SITE/embed.js" async></script>
 *
 * Options on the div:
 *   data-fact-space="name"     whose debates (lowercase letters, numbers, dashes)
 *   data-fact-debate="id"      open one debate instead of the list
 *
 * The widget stays invisible (zero height) until the debate inside it has
 * loaded and reported its size. If FACT. can't be reached it never appears: no
 * empty box, no error, nothing on the host page changes.
 *
 * Pages that add the div later (single-page apps) can call window.FACT.mount().
 * The widget runs in an iframe from the FACT. site, so it can't read or change
 * the host page; the only messages it sends are its height and "scroll to me".
 */
(function () {
  'use strict';
  var me = document.currentScript || document.querySelector('script[src*="embed.js"]');
  var ORIGIN;
  try { ORIGIN = new URL(me.src).origin; } catch (e) { return; }
  var SPACE_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
  var ID_RE = /^[A-Za-z0-9_-]{4,40}$/;

  function mount(root) {
    var els = (root || document).querySelectorAll('[data-fact-space]:not([data-fact-ready])');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var space = String(el.getAttribute('data-fact-space') || '').toLowerCase();
      var debate = el.getAttribute('data-fact-debate') || '';
      el.setAttribute('data-fact-ready', '');
      if (!SPACE_RE.test(space)) continue;
      var f = document.createElement('iframe');
      f.src = ORIGIN + '/?embed=1&space=' + encodeURIComponent(space) + (ID_RE.test(debate) ? '#/d/' + debate : '');
      f.title = 'FACT. debates';
      f.setAttribute('allow', 'clipboard-write');
      f.style.cssText = 'display:block;width:100%;border:0;overflow:hidden;height:0;visibility:hidden';
      f.scrolling = 'no';
      el.appendChild(f);
    }
  }

  window.addEventListener('message', function (e) {
    if (e.origin !== ORIGIN || !e.data || typeof e.data.type !== 'string') return;
    var frames = document.querySelectorAll('[data-fact-ready] > iframe');
    for (var i = 0; i < frames.length; i++) {
      var f = frames[i];
      if (f.contentWindow !== e.source) continue;
      if (e.data.type === 'fact:height' && e.data.height > 0) { f.style.height = Math.min(e.data.height, 20000) + 'px'; f.style.visibility = 'visible'; }
      if (e.data.type === 'fact:top' && f.getBoundingClientRect().top < 0) f.scrollIntoView({ block: 'start' });
    }
  });

  window.FACT = { mount: mount };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { mount(); });
  else mount();
})();
