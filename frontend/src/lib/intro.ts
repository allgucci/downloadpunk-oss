/**
 * Startup intro controller. The intro itself is static markup in index.html animated purely by CSS (src/index.css,
 * .intro-*), so it starts at the very first paint. public/intro-gate.js decides before that paint whether it plays
 * (once per launch). This module only adds tap-to-skip and removes the overlay when it has finished; the app keeps
 * loading underneath the whole time.
 */

/** Full sequence (ms); matches the CSS: power-on 0-0.6 s, wordmark 0.6-1.1 s, hold to 2.1 s, dissolve to 2.5 s. */
export const INTRO_MS = 2500;
/** Reduced motion: the finished logo appears, then fades out. */
export const INTRO_REDUCED_MS = 600;
export const INTRO_SKIP_FADE_MS = 200;

type IntroWindow = Pick<Window, 'setTimeout' | 'clearTimeout' | 'matchMedia'> & {
  performance: Pick<Performance, 'now'>;
  __dpIntroStart?: number;
};

export function prefersReducedMotion(win: Pick<Window, 'matchMedia'> = window): boolean {
  return win.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

export function runIntro(doc: Document = document, win: IntroWindow = window as IntroWindow): void {
  const el = doc.getElementById('intro');
  if (!el) return;
  if (doc.documentElement.classList.contains('intro-skip')) {
    el.remove();
    return;
  }
  // The CSS animation began at first paint; only wait for what is left of it.
  const started = win.__dpIntroStart ?? win.performance.now();
  const total = prefersReducedMotion(win) ? INTRO_REDUCED_MS : INTRO_MS;
  const remaining = Math.max(0, total - (win.performance.now() - started));
  let timer = win.setTimeout(() => el.remove(), remaining + 50);

  // Tap anywhere to skip: a short fade, then the app.
  el.addEventListener(
    'pointerdown',
    () => {
      el.classList.add('intro-leaving');
      win.clearTimeout(timer);
      timer = win.setTimeout(() => el.remove(), INTRO_SKIP_FADE_MS);
    },
    { once: true },
  );
}
