// Runs synchronously in <head>, before the first paint. Decides whether the startup intro (#intro in index.html)
// plays: once per fresh page load, but not again if the page reloads within 20 s of the last intro (e.g. the OS
// discarded a backgrounded app). Resuming from the background does not reload the page, so it never replays.
(function () {
  var KEY = 'dp.intro.v1';
  var GAP_MS = 20000;
  var now = Date.now();
  var play = true;
  // The administrator portal has no startup intro.
  if (/^\/admin(\/|$)/.test(location.pathname)) {
    document.documentElement.classList.add('intro-skip');
    return;
  }
  try {
    var last = Number(localStorage.getItem(KEY));
    if (last > 0 && now >= last && now - last < GAP_MS) play = false;
    else localStorage.setItem(KEY, String(now));
  } catch {
    // Storage unavailable: play.
  }
  if (!play) document.documentElement.classList.add('intro-skip');
  window.__dpIntroStart = window.performance && performance.now ? performance.now() : 0;
})();
