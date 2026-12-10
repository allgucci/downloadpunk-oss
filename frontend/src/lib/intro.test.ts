import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INTRO_MS, INTRO_REDUCED_MS, INTRO_SKIP_FADE_MS, runIntro } from './intro';

function mount() {
  document.body.innerHTML = '<div id="intro" class="intro"><p>DOWNLOADPUNK</p><p>Link in. Video out.</p></div><div id="root"></div>';
  return () => document.getElementById('intro');
}
function win(opts: { reduced?: boolean; started?: number; now?: () => number } = {}) {
  return {
    setTimeout: window.setTimeout.bind(window),
    clearTimeout: window.clearTimeout.bind(window),
    matchMedia: (q: string) => ({ matches: Boolean(opts.reduced) && q.includes('reduce') }) as MediaQueryList,
    performance: { now: opts.now ?? (() => 1000) },
    __dpIntroStart: opts.started,
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  document.documentElement.classList.remove('intro-skip');
  document.body.innerHTML = '';
});

describe('startup intro controller', () => {
  it('runs about 2.5 s and then removes the overlay, leaving the app', () => {
    const intro = mount();
    runIntro(document, win({ started: 1000 }));
    expect(INTRO_MS).toBe(2500);
    vi.advanceTimersByTime(INTRO_MS);
    expect(intro()).not.toBeNull();
    vi.advanceTimersByTime(60);
    expect(intro()).toBeNull();
    expect(document.getElementById('root')).not.toBeNull();
  });

  it('only waits for the part of the animation still to come when the app script loads late', () => {
    const intro = mount();
    runIntro(document, win({ started: 0, now: () => 2000 })); // JS arrived 2 s after first paint
    vi.advanceTimersByTime(560);
    expect(intro()).toBeNull();
  });

  it('tap anywhere skips with a short fade', () => {
    const intro = mount();
    runIntro(document, win());
    intro()!.dispatchEvent(new Event('pointerdown'));
    expect(intro()!.classList.contains('intro-leaving')).toBe(true);
    vi.advanceTimersByTime(INTRO_SKIP_FADE_MS);
    expect(intro()).toBeNull();
  });

  it('reduced motion uses the short fade-only timing', () => {
    const intro = mount();
    runIntro(document, win({ reduced: true }));
    vi.advanceTimersByTime(INTRO_REDUCED_MS + 60);
    expect(intro()).toBeNull();
  });

  it('removes the overlay immediately when the gate decided not to replay it', () => {
    const intro = mount();
    document.documentElement.classList.add('intro-skip');
    runIntro(document, win());
    expect(intro()).toBeNull();
  });
});
