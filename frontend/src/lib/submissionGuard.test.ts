import { describe, expect, it } from 'vitest';
import { SubmissionGuard } from './submissionGuard';

describe('SubmissionGuard (duplicate request prevention)', () => {
  it('drops duplicate events for the same paste', () => {
    const g = new SubmissionGuard();
    expect(g.tryBegin('k')).toBe(true); // paste event
    expect(g.tryBegin('k')).toBe(false); // change event
    expect(g.tryBegin('k')).toBe(false); // StrictMode re-run
  });

  it('never allows a second submission while one is in flight, even when forced', () => {
    const g = new SubmissionGuard();
    g.tryBegin('k');
    expect(g.tryBegin('k', { force: true })).toBe(false);
    g.end('k');
    expect(g.tryBegin('k', { force: true })).toBe(true);
  });

  it('suppresses automatic resubmission within the window but allows it afterwards', () => {
    let now = 0;
    const g = new SubmissionGuard(10_000, () => now);
    g.tryBegin('k');
    g.end('k');
    now = 5_000;
    expect(g.tryBegin('k')).toBe(false);
    now = 10_001;
    expect(g.tryBegin('k')).toBe(true);
  });

  it('treats different links independently', () => {
    const g = new SubmissionGuard();
    expect(g.tryBegin('a')).toBe(true);
    expect(g.tryBegin('b')).toBe(true);
  });
});
