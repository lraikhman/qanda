// Loaded in <head> before any stylesheet: sets data-theme from the viewer's saved choice before first paint (no flash).
// Choices: device (default: follow the system and track changes while the page is open), light, dark.
(function () {
  var m = 'device'; try { m = localStorage.getItem('qaColorMode') || 'device'; } catch (e) {}
  var q = window.matchMedia('(prefers-color-scheme: light)');
  function apply() { document.documentElement.dataset.theme = m === 'light' || (m === 'device' && q.matches) ? 'light' : 'dark'; }
  apply();
  // Follow the system live, and follow a change made in another tab or by the picker.
  q.addEventListener('change', function () { try { m = localStorage.getItem('qaColorMode') || 'device'; } catch (e) {} if (m === 'device') apply(); });
  window.addEventListener('storage', function (e) { if (e.key === 'qaColorMode') { m = e.newValue || 'device'; apply(); } });
  window.addEventListener('qa-colormode', function (e) { m = e.detail; apply(); });
})();
