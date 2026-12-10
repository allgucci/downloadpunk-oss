import { describe, expect, it } from 'vitest';
import { detectPlatform, extractUrl, isPlatform, PLATFORM_LABEL, PLATFORMS } from './platform';

describe('client platform detection', () => {
  it.each([
    ['https://www.tiktok.com/@nasa/video/7600000000000000001', 'tiktok'],
    ['https://vm.tiktok.com/ZMabc123/', 'tiktok'],
    ['https://www.instagram.com/reel/CDUMkliABpa/?igsh=x', 'instagram'],
    ['https://fb.watch/abcDEF123/', 'facebook'],
    ['https://m.facebook.com/watch/?v=647537299265662', 'facebook'],
    ['Watch this!! https://www.instagram.com/reel/CDUMkliABpa/ 🔥', 'instagram'],
    ['www.tiktok.com/@nasa/video/7600000000000000001', 'tiktok'],
  ])('%s -> %s', (text, platform) => {
    expect(detectPlatform(text)?.platform).toBe(platform);
  });

  it.each(['', 'hello', 'https://youtube.com/watch?v=1', 'https://tiktok.com.evil.io/@a/video/1', 'https://www.tiktok.com/', 'javascript:alert(1)'])(
    'rejects %j',
    (text) => expect(detectPlatform(text)).toBeNull(),
  );

  it('produces the same key for tracking-parameter variants', () => {
    const a = detectPlatform('https://www.tiktok.com/@nasa/video/1?is_from_webapp=1')!;
    const b = detectPlatform('https://m.tiktok.com/@nasa/video/1/')!;
    expect(a.key).toBe(b.key);
    const c = detectPlatform('https://www.facebook.com/watch/?v=1&mibextid=x')!;
    const d = detectPlatform('https://m.facebook.com/watch?v=1')!;
    expect(c.key).toBe(d.key);
    expect(detectPlatform('https://www.facebook.com/watch/?v=2')!.key).not.toBe(c.key);
  });

  it('trims trailing punctuation', () => {
    expect(extractUrl('(see https://fb.watch/abc123/).')).toBe('https://fb.watch/abc123/');
  });
});

describe('X detection', () => {
  it.each([
    ['https://x.com/NASA/status/1349365911120195585', 'x'],
    ['https://twitter.com/NASA/status/1349365911120195585?s=20', 'x'],
    ['https://mobile.twitter.com/NASA/status/1349365911120195585', 'x'],
    ['https://t.co/zom968d0a0', 'x'],
  ])('%s -> %s', (text, platform) => expect(detectPlatform(text)?.platform).toBe(platform));

  it.each(['https://x.com/NASA', 'https://x.com/search?q=nasa'])('does not auto-start non-video link %s', (text) => expect(detectPlatform(text)).toBeNull());

  it('uses one key per post across link styles (duplicate suppression)', () => {
    expect(detectPlatform('https://twitter.com/a/status/1349365911120195585?s=20')!.key).toBe(detectPlatform('https://x.com/b/status/1349365911120195585')!.key);
    expect(detectPlatform('https://x.com/b/status/1349365911120195585/video/2')!.key).not.toBe(detectPlatform('https://x.com/b/status/1349365911120195585')!.key);
  });
});

describe('supported platforms', () => {
  it('are TikTok, Instagram, Facebook and X', () => {
    expect(PLATFORMS).toEqual(['tiktok', 'instagram', 'facebook', 'x']);
    expect(PLATFORMS.map((p) => PLATFORM_LABEL[p])).toEqual(['TikTok', 'Instagram', 'Facebook', 'X']);
    expect(isPlatform('x')).toBe(true);
    expect(isPlatform('youtube')).toBe(false);
  });

  it.each([
    'https://www.youtube.com/watch?v=yj6LYpZosRU',
    'https://youtu.be/yj6LYpZosRU',
    'https://www.youtube.com/shorts/k5Z7sFwFF7Q',
    'Watch youtube.com/shorts/k5Z7sFwFF7Q',
  ])('YouTube is no longer detected: %s', (text) => expect(detectPlatform(text)).toBeNull());
});
