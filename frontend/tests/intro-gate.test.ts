// @vitest-environment jsdom
/// <reference lib="dom" />
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'intro-gate.js'), 'utf8');
const runGate = () => new Function(src)();
const skipped = () => document.documentElement.classList.contains('intro-skip');

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  document.documentElement.classList.remove('intro-skip');
});

describe('intro gate (runs before first paint)', () => {
  it('plays on a fresh launch and again on a later launch', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    runGate();
    expect(skipped()).toBe(false);
    vi.setSystemTime(1_000_000 + 20_000);
    runGate();
    expect(skipped()).toBe(false);
  });

  it('does not replay when the page reloads within 20 s (e.g. iOS discarded the backgrounded app)', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    runGate();
    vi.setSystemTime(1_005_000);
    runGate();
    expect(skipped()).toBe(true);
  });

  it('plays when the stored time is in the future (clock changed) or storage is broken', () => {
    vi.useFakeTimers({ now: 5_000_000 });
    runGate();
    vi.setSystemTime(1_000_000);
    runGate();
    expect(skipped()).toBe(false);
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    runGate();
    expect(skipped()).toBe(false);
    spy.mockRestore();
  });

  it('records when the intro started for the controller', () => {
    runGate();
    expect(typeof (window as { __dpIntroStart?: number }).__dpIntroStart).toBe('number');
  });
});
