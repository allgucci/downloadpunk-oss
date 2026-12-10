import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/errors.js';
import { NoRedirectError, resolveShortUrl } from '../src/net/resolveShortUrl.js';
import { assertPublicHost, isPrivateAddress } from '../src/net/ssrf.js';
import { parseVideoUrl } from '../src/platforms/detect.js';

const publicResolver = async () => ['157.240.1.35'];

function redirects(map: Record<string, { status: number; location?: string }>) {
  return vi.fn(async (url: string | URL | Request) => {
    const key = url.toString();
    const r = map[key];
    if (!r) throw new Error(`unexpected fetch ${key}`);
    return new Response(null, { status: r.status, headers: r.location ? { location: r.location } : {} });
  }) as unknown as typeof fetch;
}

async function errCode(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e instanceof AppError ? e.code : 'OTHER';
  }
  return undefined;
}

describe('short URL resolution', () => {
  it('follows a TikTok short link to the canonical video', async () => {
    const fetchImpl = redirects({
      'https://vm.tiktok.com/ZMabc123/': { status: 301, location: 'https://www.tiktok.com/@nasa/video/7600000000000000001?_r=1&u_code=x' },
    });
    const out = await resolveShortUrl(parseVideoUrl('https://vm.tiktok.com/ZMabc123/'), { fetchImpl, resolver: publicResolver });
    expect(out.url).toBe('https://www.tiktok.com/@nasa/video/7600000000000000001');
    expect(out.isShort).toBe(false);
  });

  it('follows multi-hop Facebook share links with relative redirects', async () => {
    const fetchImpl = redirects({
      'https://www.facebook.com/share/v/1AbCdEf/': { status: 302, location: 'https://m.facebook.com/share/v/1AbCdEf/' },
      'https://m.facebook.com/share/v/1AbCdEf/': { status: 302, location: '/watch/?v=647537299265662&rdid=abc' },
    });
    const out = await resolveShortUrl(parseVideoUrl('https://www.facebook.com/share/v/1AbCdEf/'), { fetchImpl, resolver: publicResolver });
    expect(out.url).toBe('https://www.facebook.com/watch/?v=647537299265662');
  });

  it('rejects redirects to non-platform hosts (open redirect / SSRF pivot)', async () => {
    const fetchImpl = redirects({ 'https://fb.watch/abcDEF123/': { status: 302, location: 'http://169.254.169.254/latest/meta-data/' } });
    expect(await errCode(resolveShortUrl(parseVideoUrl('https://fb.watch/abcDEF123/'), { fetchImpl, resolver: publicResolver }))).toBe('REDIRECT_REJECTED');
  });

  it('rejects platform hosts that resolve to private addresses', async () => {
    const fetchImpl = redirects({});
    const resolver = async () => ['10.0.0.5'];
    expect(await errCode(resolveShortUrl(parseVideoUrl('https://vm.tiktok.com/ZMabc123/'), { fetchImpl, resolver }))).toBe('REDIRECT_REJECTED');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('stops redirect loops', async () => {
    const fetchImpl = redirects({
      'https://vm.tiktok.com/ZMabc123/': { status: 302, location: 'https://vm.tiktok.com/ZMabc456/' },
      'https://vm.tiktok.com/ZMabc456/': { status: 302, location: 'https://vm.tiktok.com/ZMabc123/' },
    });
    expect(await errCode(resolveShortUrl(parseVideoUrl('https://vm.tiktok.com/ZMabc123/'), { fetchImpl, resolver: publicResolver, maxHops: 4 }))).toBe('REDIRECT_REJECTED');
  });

  it('reports expired short links that bounce to the home page', async () => {
    const fetchImpl = redirects({ 'https://vm.tiktok.com/ZMdead1/': { status: 302, location: 'https://www.tiktok.com/?_r=1' } });
    expect(await errCode(resolveShortUrl(parseVideoUrl('https://vm.tiktok.com/ZMdead1/'), { fetchImpl, resolver: publicResolver }))).toBe('UNAVAILABLE');
  });

  it('detects login walls', async () => {
    const fetchImpl = redirects({ 'https://fb.watch/abcDEF123/': { status: 302, location: 'https://www.facebook.com/login/?next=x' } });
    expect(await errCode(resolveShortUrl(parseVideoUrl('https://fb.watch/abcDEF123/'), { fetchImpl, resolver: publicResolver }))).toBe('PRIVATE_OR_LOGIN_REQUIRED');
  });

  it('signals NoRedirectError when the platform answers 200 without redirecting', async () => {
    const fetchImpl = redirects({ 'https://vm.tiktok.com/ZMabc123/': { status: 200 } });
    await expect(resolveShortUrl(parseVideoUrl('https://vm.tiktok.com/ZMabc123/'), { fetchImpl, resolver: publicResolver })).rejects.toBeInstanceOf(NoRedirectError);
  });

  it('rejects photo slideshows discovered after redirect', async () => {
    const fetchImpl = redirects({ 'https://vm.tiktok.com/ZMabc123/': { status: 301, location: 'https://www.tiktok.com/@a/photo/7600000000000000001' } });
    expect(await errCode(resolveShortUrl(parseVideoUrl('https://vm.tiktok.com/ZMabc123/'), { fetchImpl, resolver: publicResolver }))).toBe('UNSUPPORTED_CONTENT');
  });

  it('returns canonical URLs untouched without any network access', async () => {
    const fetchImpl = redirects({});
    const p = parseVideoUrl('https://www.tiktok.com/@nasa/video/7600000000000000001');
    expect(await resolveShortUrl(p, { fetchImpl })).toBe(p);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

/** Facebook-like server: browser-looking requests without fetch metadata get a 200 interstitial (no redirect). */
function facebookLike(map: Record<string, { status: number; location?: string }>, opts: { refuseNavigation?: boolean } = {}) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const key = url.toString();
    const r = map[key];
    if (!r) throw new Error(`unexpected fetch ${key}`);
    const h = new Headers(init?.headers);
    const ua = h.get('user-agent') ?? '';
    const navigation = h.get('sec-fetch-mode') === 'navigate';
    const browserLike = /Safari|Chrome/.test(ua);
    if (r.location && browserLike && (!navigation || opts.refuseNavigation)) return new Response('<html>interstitial</html>', { status: 200 });
    return new Response(null, { status: r.status, headers: r.location ? { location: r.location } : {} });
  }) as unknown as typeof fetch & { mock: { calls: [string, RequestInit][] } };
}

const reelRedirect =
  'https://www.facebook.com/reel/1111222233334444/?fs=e&mibextid=wwXIfr&rdid=AbCdEfGhIjKlMnOp&share_url=https%3A%2F%2Fwww.facebook.com%2Fshare%2Fr%2F1AbCdEfGhI%2F%3Fmibextid%3DwwXIfr';

describe('Facebook share link resolution', () => {
  it('resolves /share/r/ reel links (with mibextid) to the canonical reel URL', async () => {
    const fetchImpl = facebookLike({ 'https://www.facebook.com/share/r/1AbCdEfGhI/': { status: 302, location: reelRedirect } });
    const out = await resolveShortUrl(parseVideoUrl('https://www.facebook.com/share/r/1AbCdEfGhI/?mibextid=wwXIfr'), { fetchImpl, resolver: publicResolver });
    expect(out).toMatchObject({ platform: 'facebook', url: 'https://www.facebook.com/reel/1111222233334444', isShort: false, id: '1111222233334444' });
    // The first request is a complete navigation request, which Facebook answers with the redirect.
    expect(new Headers(fetchImpl.mock.calls[0]![1].headers).get('sec-fetch-mode')).toBe('navigate');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('retries a hop with a plain client profile when Facebook refuses the browser profile', async () => {
    const fetchImpl = facebookLike({ 'https://www.facebook.com/share/r/1AbCdEfGhI/': { status: 302, location: reelRedirect } }, { refuseNavigation: true });
    const out = await resolveShortUrl(parseVideoUrl('https://www.facebook.com/share/r/1AbCdEfGhI/'), { fetchImpl, resolver: publicResolver });
    expect(out.url).toBe('https://www.facebook.com/reel/1111222233334444');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['https://www.facebook.com/share/v/1AbCdEf9/', 'https://www.facebook.com/watch/?v=647537299265662&rdid=abc', 'https://www.facebook.com/watch/?v=647537299265662'],
    ['https://www.facebook.com/share/v/1AbCdEf9/', '/cnn/videos/10155529876156509/?mibextid=x', 'https://www.facebook.com/cnn/videos/10155529876156509/'],
    ['https://www.facebook.com/share/p/1AbCdEf9/', 'https://www.facebook.com/permalink.php?story_fbid=pfbid0Fnzhm8U&id=100073071055552&rdid=q', 'https://www.facebook.com/permalink.php?story_fbid=pfbid0Fnzhm8U&id=100073071055552'],
    ['https://www.facebook.com/share/1AbCdEf9/', reelRedirect, 'https://www.facebook.com/reel/1111222233334444'],
    ['https://fb.watch/abcDEF123/', 'https://www.facebook.com/watch/?v=647537299265662&ref=sharing', 'https://www.facebook.com/watch/?v=647537299265662'],
  ])('resolves %s via %s', async (share, location, expected) => {
    const fetchImpl = facebookLike({ [share]: { status: 302, location } });
    expect((await resolveShortUrl(parseVideoUrl(share), { fetchImpl, resolver: publicResolver })).url).toBe(expected);
  });

  it('follows web./m. share hops to the canonical reel', async () => {
    const fetchImpl = facebookLike({
      'https://www.facebook.com/share/r/1AbCdEfGhI/': { status: 302, location: 'https://m.facebook.com/share/r/1AbCdEfGhI/?_rdc=1&_rdr' },
      'https://m.facebook.com/share/r/1AbCdEfGhI/?_rdc=1&_rdr': { status: 302, location: 'https://m.facebook.com/reel/1111222233334444/?fs=e&refsrc=deprecated&_rdr' },
    });
    const out = await resolveShortUrl(parseVideoUrl('https://web.facebook.com/share/r/1AbCdEfGhI/'), { fetchImpl, resolver: publicResolver });
    expect(out.url).toBe('https://www.facebook.com/reel/1111222233334444');
  });

  it('reports RESOLVE_FAILED (not UNSUPPORTED_URL) when Facebook will not redirect a valid share link', async () => {
    const fetchImpl = facebookLike({ 'https://www.facebook.com/share/r/1AbCdEfGhI/': { status: 200 } });
    expect(await errCode(resolveShortUrl(parseVideoUrl('https://www.facebook.com/share/r/1AbCdEfGhI/'), { fetchImpl, resolver: publicResolver }))).toBe('RESOLVE_FAILED');
    expect(fetchImpl).toHaveBeenCalledTimes(2); // both header profiles, no more
  });

  it('reports RESOLVE_FAILED when the share link cannot be fetched', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    expect(await errCode(resolveShortUrl(parseVideoUrl('https://www.facebook.com/share/v/1AbCdEf9/'), { fetchImpl, resolver: publicResolver }))).toBe('RESOLVE_FAILED');
  });

  it('reports NO_VIDEO when a share link ends on a Facebook page that is not a video', async () => {
    const fetchImpl = facebookLike({
      'https://www.facebook.com/share/p/1AbCdEf9/': { status: 302, location: 'https://www.facebook.com/photo/?fbid=123456789' },
      'https://www.facebook.com/photo/?fbid=123456789': { status: 200 },
    });
    expect(await errCode(resolveShortUrl(parseVideoUrl('https://www.facebook.com/share/p/1AbCdEf9/'), { fetchImpl, resolver: publicResolver }))).toBe('NO_VIDEO');
  });

  it('reports dead fb.watch links that bounce to the bare /watch/ feed as unavailable', async () => {
    const fetchImpl = facebookLike({ 'https://fb.watch/zzzzzzzz1/': { status: 302, location: 'https://www.facebook.com/watch/' } });
    expect(await errCode(resolveShortUrl(parseVideoUrl('https://fb.watch/zzzzzzzz1/'), { fetchImpl, resolver: publicResolver }))).toBe('UNAVAILABLE');
  });

  it('uses a login redirect only to learn an allow-listed canonical video URL', async () => {
    const next = encodeURIComponent('https://www.facebook.com/reel/1111222233334444/?fs=e');
    const fetchImpl = facebookLike({ 'https://www.facebook.com/share/r/1AbCdEfGhI/': { status: 302, location: `https://www.facebook.com/login/?next=${next}` } });
    expect((await resolveShortUrl(parseVideoUrl('https://www.facebook.com/share/r/1AbCdEfGhI/'), { fetchImpl, resolver: publicResolver })).url).toBe('https://www.facebook.com/reel/1111222233334444');
  });

  it.each([
    'https://www.facebook.com/login/?next=x',
    `https://www.facebook.com/login/?next=${encodeURIComponent('https://evil.example/reel/1111222233334444')}`,
    `https://www.facebook.com/login/?next=${encodeURIComponent('https://www.facebook.com/share/r/1AbCdEfGhI/')}`,
    'https://www.facebook.com/checkpoint/?next',
  ])('still reports a login wall for %s', async (location) => {
    const fetchImpl = facebookLike({ 'https://www.facebook.com/share/r/1AbCdEfGhI/': { status: 302, location } });
    expect(await errCode(resolveShortUrl(parseVideoUrl('https://www.facebook.com/share/r/1AbCdEfGhI/'), { fetchImpl, resolver: publicResolver }))).toBe('PRIVATE_OR_LOGIN_REQUIRED');
  });

  it('keeps redirect validation for Facebook share links', async () => {
    const fetchImpl = facebookLike({ 'https://www.facebook.com/share/r/1AbCdEfGhI/': { status: 302, location: 'https://l.facebook.com.evil.io/reel/1111222233334444' } });
    expect(await errCode(resolveShortUrl(parseVideoUrl('https://www.facebook.com/share/r/1AbCdEfGhI/'), { fetchImpl, resolver: publicResolver }))).toBe('REDIRECT_REJECTED');
    const privateHost = facebookLike({});
    expect(await errCode(resolveShortUrl(parseVideoUrl('https://www.facebook.com/share/r/1AbCdEfGhI/'), { fetchImpl: privateHost, resolver: async () => ['127.0.0.1'] }))).toBe('REDIRECT_REJECTED');
    expect(privateHost).not.toHaveBeenCalled();
  });

  it('leaves TikTok and Instagram short links on the original single request profile', async () => {
    const fetchImpl = redirects({ 'https://vm.tiktok.com/ZMabc123/': { status: 200 }, 'https://www.instagram.com/share/reel/BAxyz123/': { status: 200 } });
    await expect(resolveShortUrl(parseVideoUrl('https://vm.tiktok.com/ZMabc123/'), { fetchImpl, resolver: publicResolver })).rejects.toBeInstanceOf(NoRedirectError);
    await expect(resolveShortUrl(parseVideoUrl('https://www.instagram.com/share/reel/BAxyz123/'), { fetchImpl, resolver: publicResolver })).rejects.toBeInstanceOf(NoRedirectError);
    const calls = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls;
    expect(calls).toHaveLength(2);
    for (const [, init] of calls) expect(new Headers(init.headers).get('user-agent')).toContain('iPhone');
  });
});

describe('SSRF address checks', () => {
  it.each(['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe', '64:ff9b::a00:1', 'not-an-ip'])(
    '%s is private',
    (ip) => expect(isPrivateAddress(ip)).toBe(true),
  );
  it.each(['157.240.1.35', '8.8.8.8', '172.32.0.1', '2a03:2880:f12f:83:face:b00c:0:25de'])('%s is public', (ip) => expect(isPrivateAddress(ip)).toBe(false));

  it.each([
    '::127.0.0.1', // deprecated IPv4-compatible
    '::a9fe:a9fe', // same, hex notation (169.254.169.254)
    '0:0:0:0:0:ffff:10.0.0.1', // expanded IPv4-mapped
    '::ffff:0:192.168.0.1', // IPv4-translated
    '2002:c0a8:101::1', // 6to4 wrapping 192.168.1.1
    '2001:0:4136:e378:8000:63bf:3fff:fdd2', // Teredo
    '64:ff9b:1::a00:1', // local-use NAT64
    '100::1', // discard-only
    '2001:db8::1',
    '2001:10::1', // ORCHID
    'fec0::1', // site-local
    'ff02::1',
    'fe80::1%eth0', // link-local with zone
  ])('%s (IPv6 special-purpose or embedded IPv4) is private', (ip) => expect(isPrivateAddress(ip)).toBe(true));

  it.each(['2606:4700:4700::1111', '2a03:2880:f12f:83:face:b00c:0:25de', '2001:4860:4860::8888', '::ffff:157.240.1.35'])('%s is public', (ip) =>
    expect(isPrivateAddress(ip)).toBe(false),
  );

  it('rejects hosts where any resolved address is private', async () => {
    expect(await errCode(assertPublicHost('www.tiktok.com', async () => ['157.240.1.35', '127.0.0.1']))).toBe('REDIRECT_REJECTED');
    expect(await errCode(assertPublicHost('1.2.3.4', publicResolver))).toBe('REDIRECT_REJECTED');
    await expect(assertPublicHost('www.tiktok.com', publicResolver)).resolves.toBeUndefined();
  });
});
