/**
 * Prevents the same link being submitted more than once by the many events a single paste can fire on iOS
 * (paste, input, change, clipboard button, URL parameter, React StrictMode double effects...).
 *
 *  - A key that is in flight is never submitted again.
 *  - A key submitted within `windowMs` is ignored unless the user explicitly forces a retry.
 */
export class SubmissionGuard {
  private readonly inFlight = new Set<string>();
  private readonly recent = new Map<string, number>();
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(windowMs = 15_000, now: () => number = () => Date.now()) {
    this.windowMs = windowMs;
    this.now = now;
  }

  tryBegin(key: string, opts: { force?: boolean } = {}): boolean {
    if (this.inFlight.has(key)) return false;
    const last = this.recent.get(key);
    if (!opts.force && last !== undefined && this.now() - last < this.windowMs) return false;
    this.inFlight.add(key);
    this.recent.set(key, this.now());
    this.prune();
    return true;
  }

  end(key: string): void {
    this.inFlight.delete(key);
  }

  isInFlight(key: string): boolean {
    return this.inFlight.has(key);
  }

  private prune(): void {
    if (this.recent.size < 50) return;
    const cutoff = this.now() - this.windowMs;
    for (const [k, t] of this.recent) if (t < cutoff) this.recent.delete(k);
  }
}
