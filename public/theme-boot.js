// Applies the saved color theme before the first paint, so the page never flashes another theme.
// A classic script in <head> because the page's CSP allows no inline scripts. It keeps its own copy
// of the theme names and bar colors from theme.js; test/theme.test.mjs checks they agree.
(function () {
  var colors = { analyst: '#17191d', daylight: '#ffffff', field: '#ffffff', terminal: '#041009', nightops: '#100708', cartographer: '#f7f2e7', classic: '#10151a', command: '#0b1116' };
  var aliases = { 'default': 'classic', 'night-ops': 'nightops' };
  var theme = null;
  try {
    theme = window.localStorage.getItem('atlas-query-theme');
  } catch (error) {
    theme = null;
  }
  theme = typeof theme === 'string' ? theme.trim().toLowerCase() : '';
  theme = aliases[theme] || theme;
  if (!Object.prototype.hasOwnProperty.call(colors, theme)) theme = 'analyst';
  if (theme !== 'classic') document.documentElement.classList.add('theme-' + theme);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', colors[theme]);
})();
