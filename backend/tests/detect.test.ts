import { describe, expect, it } from 'vitest';
import { AppError } from '../src/errors.js';
import { extractUrlCandidate, parseVideoUrl, platformForHost, tryParseVideoUrl } from '../src/platforms/detect.js';

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    return err instanceof AppError ? err.code : 'NON_APP_ERROR';
  }
  return undefined;
}

describe('platform detection', () => {
  it.each([
    ['https://www.tiktok.com/@nasa/video/7600000000000000001', 'tiktok'],
    ['https://m.tiktok.com/v/7600000000000000001.html', 'tiktok'],
    ['https://vm.tiktok.com/ZMabc123/', 'tiktok'],
    ['https://vt.tiktok.com/ZSa1B2c3D', 'tiktok'],
    ['https://www.tiktok.com/t/ZT8abcDEF/', 'tiktok'],
    ['https://www.instagram.com/reel/CDUMkliABpa/', 'instagram'],
    ['https://instagram.com/p/BQ0eAlwhDrw/?igsh=abc', 'instagram'],
    ['https://www.instagram.com/reels/CDUMkliABpa/', 'instagram'],
    ['https://www.instagram.com/someuser/reel/CDUMkliABpa/', 'instagram'],
    ['https://www.instagram.com/share/reel/BAxyz123/', 'instagram'],
    ['https://www.facebook.com/watch/?v=647537299265662', 'facebook'],
    ['https://m.facebook.com/watch?v=647537299265662', 'facebook'],
    ['https://fb.watch/abcDEF123/', 'facebook'],
    ['https://www.facebook.com/share/v/1AbCdEf/', 'facebook'],
    ['https://www.facebook.com/share/r/1AbCdEf/', 'facebook'],
    ['https://www.facebook.com/reel/1234567890123', 'facebook'],
    ['https://www.facebook.com/NASA/videos/nasas-perseverance-rover/2948042888853925/', 'facebook'],
    ['https://www.facebook.com/video.php?v=637842556329505&fref=nf', 'facebook'],
  ])('%s -> %s', (url, platform) => {
    expect(parseVideoUrl(url).platform).toBe(platform);
  });

  it('matches hosts exactly, never by suffix', () => {
    expect(platformForHost('www.tiktok.com')).toBe('tiktok');
    expect(platformForHost('WWW.TIKTOK.COM.')).toBe('tiktok');
    expect(platformForHost('eviltiktok.com')).toBeNull();
    expect(platformForHost('tiktok.com.evil.net')).toBeNull();
    expect(platformForHost('facebook.com.attacker.io')).toBeNull();
    expect(platformForHost('notinstagram.com')).toBeNull();
  });
});

describe('URL validation and normalisation', () => {
  it('extracts the URL from share-sheet text', () => {
    expect(extractUrlCandidate('Check this out! https://vm.tiktok.com/ZMabc123/ 🔥')).toBe('https://vm.tiktok.com/ZMabc123/');
    expect(extractUrlCandidate('(https://www.instagram.com/reel/CDUMkliABpa/).')).toBe('https://www.instagram.com/reel/CDUMkliABpa/');
  });

  it('accepts links pasted without a scheme', () => {
    const p = parseVideoUrl('www.instagram.com/reel/CDUMkliABpa/');
    expect(p.url).toBe('https://www.instagram.com/reel/CDUMkliABpa/');
  });

  it('upgrades http to https and strips tracking parameters', () => {
    const p = parseVideoUrl('http://www.tiktok.com/@nasa/video/7600000000000000001?is_from_webapp=1&sender_device=pc&_r=1#x');
    expect(p.url).toBe('https://www.tiktok.com/@nasa/video/7600000000000000001');
    expect(p.id).toBe('7600000000000000001');
    expect(p.dedupeKey).toBe('tiktok:7600000000000000001');
  });

  it('normalises TikTok id-only forms to the canonical form', () => {
    expect(parseVideoUrl('https://m.tiktok.com/v/7600000000000000001.html').url).toBe('https://www.tiktok.com/@_/video/7600000000000000001');
    expect(parseVideoUrl('https://www.tiktok.com/embed/v2/7600000000000000001').url).toBe('https://www.tiktok.com/@_/video/7600000000000000001');
  });

  it('normalises Instagram reels and keeps only the shortcode', () => {
    const p = parseVideoUrl('https://www.instagram.com/reels/CDUMkliABpa/?utm_source=ig_web_copy_link&igsh=MzRl');
    expect(p.url).toBe('https://www.instagram.com/reel/CDUMkliABpa/');
    expect(p.dedupeKey).toBe('instagram:CDUMkliABpa');
  });

  it('keeps only the required Facebook parameters', () => {
    const p = parseVideoUrl('https://m.facebook.com/watch/?v=647537299265662&mibextid=abc&rdid=xyz');
    expect(p.url).toBe('https://www.facebook.com/watch/?v=647537299265662');
    const s = parseVideoUrl('https://m.facebook.com/story.php?story_fbid=pfbid0Fnzhm8U&id=100073071055552&ref=share');
    expect(s.url).toBe('https://www.facebook.com/story.php?story_fbid=pfbid0Fnzhm8U&id=100073071055552');
  });

  it.each([
    // Share links: tracking parameters (mibextid, rdid, ...) are dropped, never a reason to reject.
    ['https://www.facebook.com/share/r/1AbCdEfGhI/?mibextid=wwXIfr', 'https://www.facebook.com/share/r/1AbCdEfGhI/', true],
    ['https://www.facebook.com/share/v/1AbCdEf9/?mibextid=oFDknk&rdid=x', 'https://www.facebook.com/share/v/1AbCdEf9/', true],
    ['https://www.facebook.com/share/p/1AbCdEf9/', 'https://www.facebook.com/share/p/1AbCdEf9/', true],
    ['https://m.facebook.com/share/r/1AbCdEfGhI/?mibextid=wwXIfr', 'https://www.facebook.com/share/r/1AbCdEfGhI/', true],
    ['https://web.facebook.com/share/v/1AbCdEf9', 'https://www.facebook.com/share/v/1AbCdEf9/', true],
    ['Watch this https://www.facebook.com/share/r/1AbCdEfGhI/?mibextid=wwXIfr', 'https://www.facebook.com/share/r/1AbCdEfGhI/', true],
    ['https://fb.watch/abcDEF123/?mibextid=Nif5oz', 'https://fb.watch/abcDEF123/', true],
    // Canonical forms yt-dlp's Facebook extractors recognise.
    ['https://www.facebook.com/reel/1111222233334444/?fs=e&mibextid=wwXIfr&rdid=AbCd&share_url=https%3A%2F%2Fwww.facebook.com%2Fshare%2Fr%2F1AbCdEfGhI%2F', 'https://www.facebook.com/reel/1111222233334444', false],
    ['https://m.facebook.com/reel/1111222233334444/?fs=e&_rdr', 'https://www.facebook.com/reel/1111222233334444', false],
    ['https://www.facebook.com/reels/1111222233334444/', 'https://www.facebook.com/reel/1111222233334444', false],
    ['https://www.facebook.com/watch/?v=647537299265662&mibextid=wwXIfr', 'https://www.facebook.com/watch/?v=647537299265662', false],
    ['https://www.facebook.com/watch/live/?v=1823658634322275&ref=watch_permalink', 'https://www.facebook.com/watch/?v=1823658634322275', false],
    ['https://www.facebook.com/videos/1111222233334444/?mibextid=abc', 'https://www.facebook.com/watch/?v=1111222233334444', false],
    ['https://www.facebook.com/cnn/videos/10155529876156509/?mibextid=abc', 'https://www.facebook.com/cnn/videos/10155529876156509/', false],
    ['https://mbasic.facebook.com/ChristyClarkForBC/videos/vb.22819070941/10153870694020942/?type=2&theater', 'https://www.facebook.com/ChristyClarkForBC/videos/vb.22819070941/10153870694020942/', false],
    ['https://touch.facebook.com/watch?v=647537299265662', 'https://www.facebook.com/watch/?v=647537299265662', false],
    ['https://www.facebook.com/somepage/posts/pfbid02abcDEF/?mibextid=x', 'https://www.facebook.com/somepage/posts/pfbid02abcDEF/', false],
  ])('normalises Facebook URL %j', (input, url, isShort) => {
    const p = parseVideoUrl(input);
    expect(p.platform).toBe('facebook');
    expect(p.url).toBe(url);
    expect(p.isShort).toBe(isShort);
  });

  it('gives a reel the same dedupe key in every canonical form', () => {
    const keys = [
      'https://www.facebook.com/reel/1111222233334444',
      'https://www.facebook.com/reels/1111222233334444/',
      'https://www.facebook.com/videos/1111222233334444/',
      'https://m.facebook.com/watch/?v=1111222233334444&_rdr',
    ].map((u) => parseVideoUrl(u).dedupeKey);
    expect(new Set(keys)).toEqual(new Set(['facebook:1111222233334444']));
  });

  it('gives the same dedupe key to equivalent URLs', () => {
    const a = parseVideoUrl('https://www.facebook.com/watch/?v=647537299265662');
    const b = parseVideoUrl('https://m.facebook.com/watch?v=647537299265662&ref=sharing');
    const c = parseVideoUrl('https://www.facebook.com/video.php?v=647537299265662');
    expect(new Set([a.dedupeKey, b.dedupeKey, c.dedupeKey]).size).toBe(1);
  });

  it.each([
    ['', 'INVALID_URL'],
    ['hello world', 'INVALID_URL'],
    ['javascript:alert(1)', 'INVALID_URL'],
    ['ftp://www.tiktok.com/@a/video/7600000000000000001', 'INVALID_URL'],
    ['https://user:pass@www.tiktok.com/@a/video/7600000000000000001', 'INVALID_URL'],
    ['https://www.tiktok.com:8443/@a/video/7600000000000000001', 'INVALID_URL'],
    ['https://vimeo.com/76979871', 'UNSUPPORTED_URL'],
    ['https://127.0.0.1/@a/video/7600000000000000001', 'UNSUPPORTED_URL'],
    ['https://169.254.169.254/latest/meta-data', 'UNSUPPORTED_URL'],
    ['https://www.tiktok.com.evil.com/@a/video/7600000000000000001', 'UNSUPPORTED_URL'],
    ['https://www.tiktok.com/@nasa', 'UNSUPPORTED_URL'],
    ['https://www.tiktok.com/@nasa/photo/7600000000000000001', 'UNSUPPORTED_CONTENT'],
    ['https://www.instagram.com/nasa/', 'UNSUPPORTED_URL'],
    ['https://www.instagram.com/stories/nasa/1234567890/', 'UNSUPPORTED_CONTENT'],
    ['https://www.instagram.com/reel/../../etc/passwd', 'UNSUPPORTED_URL'],
    ['https://www.facebook.com/', 'UNSUPPORTED_URL'],
    ['https://www.facebook.com/login.php', 'UNSUPPORTED_URL'],
    ['https://www.facebook.com/watch/?v=notanumber', 'INVALID_URL'],
    ['https://fb.watch/', 'INVALID_URL'],
    ['https://www.facebook.com/share/r/', 'INVALID_URL'],
    ['https://www.facebook.com/share/r/abc/def/', 'INVALID_URL'],
    ['https://www.facebook.com/reels/notanumber/', 'INVALID_URL'],
    ['https://www.facebook.com.evil.com/share/r/1AbCdEfGhI/', 'UNSUPPORTED_URL'],
    ['https://facebook.evil.com/reel/1111222233334444', 'UNSUPPORTED_URL'],
  ])('rejects %j with %s', (input, expected) => {
    expect(code(() => parseVideoUrl(input))).toBe(expected);
  });

  it('rejects absurdly long input', () => {
    expect(code(() => parseVideoUrl(`https://www.tiktok.com/@a/video/7600000000000000001?x=${'a'.repeat(3000)}`))).toBe('INVALID_URL');
  });

  it('tryParseVideoUrl returns null instead of throwing', () => {
    expect(tryParseVideoUrl('not a url')).toBeNull();
  });
});

describe('shortened URL classification', () => {
  it.each([
    'https://vm.tiktok.com/ZMabc123/',
    'https://vt.tiktok.com/ZSa1B2c3D',
    'https://www.tiktok.com/t/ZT8abcDEF/',
    'https://fb.watch/abcDEF123/',
    'https://www.facebook.com/share/v/1AbCdEf/',
    'https://www.facebook.com/share/1AbCdEf/',
    'https://www.instagram.com/share/reel/BAxyz123/',
  ])('%s is a short link', (url) => {
    const p = parseVideoUrl(url);
    expect(p.isShort).toBe(true);
    expect(p.url.startsWith('https://')).toBe(true);
  });

  it('canonical links are not short', () => {
    expect(parseVideoUrl('https://www.tiktok.com/@nasa/video/7600000000000000001').isShort).toBe(false);
  });
});
