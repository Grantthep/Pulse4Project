// Runs before first paint (external file so CSP can forbid inline scripts).
// 1. Applies the saved theme.
// 2. Marks app routes so prerendered marketing markup (served by the SPA fallback) stays hidden
//    until React renders the real page. Keep SITE_PATHS in sync with src/site/meta.ts (tested).
(function () {
  var SITE_PATHS = [
    '/',
    '/features',
    '/demo',
    '/pricing',
    '/about',
    '/docs',
    '/faq',
    '/contact',
    '/legal/terms',
    '/legal/privacy',
  ];
  try {
    var t = localStorage.getItem('cp-theme') || 'system';
    var dark =
      t === 'dark' || (t === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
  } catch (e) {}
  var p = location.pathname.replace(/\/+$/, '') || '/';
  if (SITE_PATHS.indexOf(p) === -1) document.documentElement.classList.add('spa-route');
})();
