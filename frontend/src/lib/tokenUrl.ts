/** Expiry (ms since epoch) of the short-lived download token (`dt=<exp>.<session>.<sig>`) in a file URL. */
export function tokenExpiry(url: string | undefined): number | undefined {
  const m = /[?&]dt=(\d{1,12})\./.exec(url ?? '');
  return m ? Number(m[1]) * 1000 : undefined;
}

/**
 * Whether a previously used tokenised URL should be replaced by a fresh one. Every status refresh mints a new
 * token (so the URL string changes), but swapping a media element's `src` reloads - and re-downloads - the video.
 * The old URL is therefore kept until its token is close to expiring.
 */
export function shouldReplaceTokenUrl(current: string | undefined, next: string | undefined, now = Date.now(), marginMs = 90_000): boolean {
  if (current === next) return false;
  if (!current || !next) return true;
  const exp = tokenExpiry(current);
  return exp === undefined || exp - now < marginMs;
}
