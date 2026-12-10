import { AppError } from '../errors.js';
import { parseVideoUrl, platformForHost, type ParsedVideoUrl, type Platform } from '../platforms/detect.js';
import { isBlockedConnection, pinnedFetch } from './egress.js';
import { assertPublicHost, systemResolver, type HostResolver } from './ssrf.js';

/** The platform answered without an HTTP redirect; yt-dlp's own short-link extractor may still handle it. */
export class NoRedirectError extends AppError {
  constructor() {
    super('UNAVAILABLE', 'The share link did not lead to a video. It may have expired or been removed.');
  }
}

export const BROWSER_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

const DESKTOP_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

type HeaderProfile = Record<string, string>;

const DEFAULT_PROFILE: HeaderProfile = {
  'User-Agent': BROWSER_USER_AGENT,
  Accept: 'text/html,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

/**
 * Facebook answers share links (/share/r/..., /share/v/..., fb.watch/...) with a 200 JavaScript interstitial
 * instead of the HTTP redirect when the request looks like a browser that lacks fetch-metadata headers
 * (our iPhone profile gets 200, a desktop UA without Sec-Fetch-* gets 400). A complete top-level
 * navigation request - the same shape yt-dlp sends - receives the 302 to the canonical /reel/, /watch/
 * or /videos/ URL. If that is refused, a plain non-browser client also receives the 302.
 */
const FACEBOOK_PROFILES: HeaderProfile[] = [
  {
    'User-Agent': DESKTOP_USER_AGENT,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
    'Upgrade-Insecure-Requests': '1',
  },
  { 'User-Agent': 'Mozilla/5.0 (compatible; DownloadPunk/1.0)', Accept: '*/*', 'Accept-Language': 'en-US,en;q=0.9' },
];

/** X's t.co answers browsers with a JavaScript page but plain HTTP clients with the 301 to the post. */
const X_PROFILES: HeaderProfile[] = [{ 'User-Agent': 'Mozilla/5.0 (compatible; DownloadPunk/1.0)', Accept: '*/*', 'Accept-Language': 'en-US,en;q=0.9' }];

function profilesFor(platform: Platform): HeaderProfile[] {
  if (platform === 'facebook') return FACEBOOK_PROFILES;
  if (platform === 'x') return X_PROFILES;
  return [DEFAULT_PROFILE];
}

export interface ResolveOptions {
  fetchImpl?: typeof fetch;
  resolver?: HostResolver;
  maxHops?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const LOGIN_PATH = /\/(login|checkpoint|accounts\/login)(\/|\.php|$)/;

/**
 * Facebook sometimes sends anonymous clients to /login/?next=<target> instead of straight to the target.
 * The `next` parameter only *names* the destination; it is used solely when it is itself a canonical,
 * allow-listed Facebook video URL. Extraction then runs as a normal logged-out request, so private or
 * login-only videos still fail with PRIVATE_OR_LOGIN_REQUIRED.
 */
function facebookLoginTarget(loginUrl: URL): ParsedVideoUrl | null {
  const next = loginUrl.searchParams.get('next');
  if (!next) return null;
  try {
    const target = new URL(next, loginUrl);
    if (target.protocol !== 'https:' || platformForHost(target.hostname) !== 'facebook') return null;
    const parsed = parseVideoUrl(target.toString());
    return parsed.isShort ? null : parsed;
  } catch {
    return null;
  }
}

/**
 * Follows the redirects of a share/short link *manually*, validating every hop:
 *  - every hop must stay on an allow-listed platform host (no open-redirect pivoting),
 *  - every hop's host must resolve to public addresses (SSRF defence in depth), checked before the request and
 *    again inside the connection's own DNS lookup (pinning - no DNS-rebinding window),
 *  - the chain is bounded in length and time.
 * Response bodies are never read. Returns the parsed canonical URL.
 */
export async function resolveShortUrl(start: ParsedVideoUrl, opts: ResolveOptions = {}): Promise<ParsedVideoUrl> {
  if (!start.isShort) return start;
  const fetchImpl = opts.fetchImpl ?? pinnedFetch();
  const resolver = opts.resolver ?? systemResolver;
  const maxHops = opts.maxHops ?? 6;
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 15_000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const facebook = start.platform === 'facebook';
  const profiles = profilesFor(start.platform);

  let current = new URL(start.url);
  // True when `current` was reached by a redirect but is not itself a recognisable video or share URL.
  let currentUnrecognised = false;
  for (let hop = 0; hop <= maxHops; hop++) {
    if (!platformForHost(current.hostname) || current.protocol !== 'https:') {
      throw new AppError('REDIRECT_REJECTED', 'The share link redirected somewhere unexpected.');
    }
    await assertPublicHost(current.hostname, resolver);

    let location: string | null = null;
    for (const headers of profiles) {
      let res: Response;
      try {
        res = await fetchImpl(current.toString(), { method: 'GET', redirect: 'manual', signal, headers });
      } catch (err) {
        if (signal.aborted) throw new AppError('TIMEOUT', 'Timed out while opening the share link.', { cause: err });
        if (isBlockedConnection(err)) {
          throw new AppError('REDIRECT_REJECTED', 'That link resolves to a disallowed network address.', { cause: err });
        }
        if (facebook) {
          throw new AppError('RESOLVE_FAILED', 'Could not open the Facebook share link to find the video. Try again later.', { cause: err });
        }
        throw new AppError('UNAVAILABLE', 'Could not open the share link.', { cause: err });
      }
      // Never buffer bodies from redirects.
      void res.body?.cancel().catch(() => undefined);
      location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
      if (location) break;
    }

    if (!location) {
      if (!facebook) throw new NoRedirectError();
      // yt-dlp's Facebook extractors cannot open share links themselves, so there is no fallback here.
      if (hop === 0) {
        throw new AppError(
          'RESOLVE_FAILED',
          'Facebook did not reveal which video this share link points to. The link may have expired, the video may have been removed or restricted, or Facebook may be limiting requests from the server.',
        );
      }
      if (currentUnrecognised) {
        throw new AppError('NO_VIDEO', 'That Facebook share link does not lead to a video.');
      }
      throw new AppError('RESOLVE_FAILED', 'The Facebook share link stopped redirecting before reaching the video.');
    }

    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new AppError('REDIRECT_REJECTED', 'The share link returned an invalid redirect.');
    }
    if (next.protocol === 'http:') next.protocol = 'https:';
    if (!platformForHost(next.hostname)) {
      throw new AppError('REDIRECT_REJECTED', 'The share link redirected to a site that is not supported.');
    }
    if (next.pathname === '/' || next.pathname === '' || (facebook && /^\/watch\/?$/.test(next.pathname) && !next.searchParams.has('v'))) {
      // Dead/expired share links bounce to the platform home page (fb.watch bounces to the bare /watch/ feed).
      throw new AppError('UNAVAILABLE', 'That share link has expired or the video was removed.');
    }
    if (LOGIN_PATH.test(next.pathname)) {
      const target = facebook ? facebookLoginTarget(next) : null;
      if (target) return target;
      throw new AppError('PRIVATE_OR_LOGIN_REQUIRED', 'The platform requires a login to view this video.');
    }

    // Stop as soon as we reach a canonical video URL.
    let parsed: ParsedVideoUrl | null = null;
    try {
      parsed = parseVideoUrl(next.toString());
    } catch (err) {
      // Intermediate hops (e.g. tiktok.com/link/v2?...) may not be video URLs yet; keep following
      // as long as the host is allowed. Content-type errors are definitive though.
      if (err instanceof AppError && err.code === 'UNSUPPORTED_CONTENT') throw err;
    }
    if (parsed && !parsed.isShort) return parsed;
    currentUnrecognised = parsed === null;
    current = next;
  }
  throw new AppError('REDIRECT_REJECTED', 'The share link redirected too many times.');
}
