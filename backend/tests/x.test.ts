import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/errors.js';
import { selectFormats, type YtdlpFormat } from '../src/extract/formatSelection.js';
import { classifyYtdlpError } from '../src/extract/ytdlp.js';
import { enrichUnknownFormats, isProbeableCdnUrl } from '../src/extract/enrichFormats.js';
import type { JobContext } from '../src/jobs/jobManager.js';
import { createPipeline, formatClock, videoTooLong } from '../src/jobs/pipeline.js';
import { resolveShortUrl } from '../src/net/resolveShortUrl.js';
import { parseVideoUrl } from '../src/platforms/detect.js';
import { tempRoot } from './helpers.js';

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    return err instanceof AppError ? err.code : 'NON_APP_ERROR';
  }
  return undefined;
}

// ---- URL detection -------------------------------------------------------------------------------------------

describe('X / Twitter links', () => {
  it.each([
    ['https://x.com/NASA/status/1349365911120195585', 'https://x.com/NASA/status/1349365911120195585'],
    ['https://twitter.com/NASA/status/1349365911120195585', 'https://x.com/NASA/status/1349365911120195585'],
    ['https://mobile.twitter.com/NASA/status/1349365911120195585', 'https://x.com/NASA/status/1349365911120195585'],
    ['https://mobile.x.com/NASA/status/1349365911120195585', 'https://x.com/NASA/status/1349365911120195585'],
    ['https://www.x.com/NASA/status/1349365911120195585?s=20&t=AbCdEf', 'https://x.com/NASA/status/1349365911120195585'],
    ['https://x.com/i/status/1349365911120195585', 'https://x.com/i/status/1349365911120195585'],
    ['https://twitter.com/i/web/status/1349365911120195585', 'https://x.com/i/status/1349365911120195585'],
    ['Look https://x.com/NASA/status/1349365911120195585?s=46 wow', 'https://x.com/NASA/status/1349365911120195585'],
    ['x.com/NASA/status/1349365911120195585', 'https://x.com/NASA/status/1349365911120195585'],
    // GIFs are often linked as /photo/1: that means the post, not a video index.
    ['https://twitter.com/giphz/status/657991469417025536/photo/1', 'https://x.com/giphz/status/657991469417025536'],
  ])('%s -> %s', (input, url) => {
    const p = parseVideoUrl(input);
    expect(p).toMatchObject({ platform: 'x', url, isShort: false });
    expect(p.dedupeKey).toBe(`x:${p.id}`);
  });

  it('keeps an explicit video index of a multi-video post', () => {
    const p = parseVideoUrl('https://twitter.com/CTVJLaidlaw/status/1600649710662213632/video/2?s=20');
    expect(p).toMatchObject({ url: 'https://x.com/CTVJLaidlaw/status/1600649710662213632/video/2', itemIndex: 2, dedupeKey: 'x:1600649710662213632:v2' });
  });

  it('treats t.co links as short links to resolve', () => {
    expect(parseVideoUrl('https://t.co/zom968d0a0')).toMatchObject({ platform: 'x', isShort: true, url: 'https://t.co/zom968d0a0' });
  });

  it.each([
    ['https://x.com/i/spaces/1AbCdEfGhIjKl', 'UNSUPPORTED_CONTENT'],
    ['https://x.com/i/broadcasts/1MnOpQrStUvWx', 'UNSUPPORTED_CONTENT'],
    ['https://x.com/NASA', 'UNSUPPORTED_URL'],
    ['https://x.com/search?q=nasa', 'UNSUPPORTED_URL'],
    ['https://x.com/NASA/status/abc', 'INVALID_URL'],
    ['https://t.co/', 'INVALID_URL'],
    ['https://x.com.evil.io/NASA/status/1349365911120195585', 'UNSUPPORTED_URL'],
  ])('rejects %s (%s)', (input, expected) => expect(code(() => parseVideoUrl(input))).toBe(expected));
});

describe('YouTube links (not supported)', () => {
  it.each([
    'https://www.youtube.com/watch?v=yj6LYpZosRU',
    'https://youtu.be/yj6LYpZosRU',
    'https://www.youtube.com/shorts/k5Z7sFwFF7Q',
    'https://m.youtube.com/shorts/k5Z7sFwFF7Q?feature=share',
  ])('rejects %s as an unsupported site', (input) => {
    expect(code(() => parseVideoUrl(input))).toBe('UNSUPPORTED_URL');
    expect(() => parseVideoUrl(input)).toThrowError('Only TikTok, Instagram, Facebook or X links are supported.');
  });

  it('does not pick a bare YouTube link out of pasted text', () => {
    expect(code(() => parseVideoUrl('Check this youtube.com/shorts/k5Z7sFwFF7Q'))).toBe('INVALID_URL');
  });
});

describe('t.co resolution', () => {
  const publicResolver = async () => ['104.244.42.1'];
  it('expands t.co with a plain HTTP client (browsers get a script page) and stops at the post', async () => {
    const fetchImpl = vi.fn(async (_u: string | URL | Request, init?: RequestInit) => {
      const ua = new Headers(init?.headers).get('user-agent') ?? '';
      if (/iPhone|Chrome/.test(ua)) return new Response('<script>', { status: 200 });
      return new Response(null, { status: 301, headers: { location: 'https://twitter.com/BAKKOOONN/status/1696256659889565950/photo/1' } });
    }) as unknown as typeof fetch;
    const out = await resolveShortUrl(parseVideoUrl('https://t.co/zom968d0a0'), { fetchImpl, resolver: publicResolver });
    expect(out).toMatchObject({ platform: 'x', url: 'https://x.com/BAKKOOONN/status/1696256659889565950', isShort: false });
  });

  it('never follows a t.co link to an unsupported site', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 301, headers: { location: 'https://evil.example/' } })) as unknown as typeof fetch;
    await expect(resolveShortUrl(parseVideoUrl('https://t.co/abcd1234'), { fetchImpl, resolver: publicResolver })).rejects.toMatchObject({ code: 'REDIRECT_REJECTED' });
  });
});

// ---- Error classification ------------------------------------------------------------------------------------

describe('X and generic error classification', () => {
  it.each([
    ['ERROR: [twitter] 657991469417025536: No video could be found in this tweet', 'NO_VIDEO'],
    ['ERROR: [twitter] 1: NSFW tweet requires authentication. Use --cookies', 'PRIVATE_OR_LOGIN_REQUIRED'],
    ['ERROR: [facebook] 1: This live event will begin in 3 hours.', 'LIVE_UNSUPPORTED'],
    ['ERROR: [facebook] 1: This video is DRM protected', 'UNSUPPORTED_CONTENT'],
    ['ERROR: [twitter] 1: This content is not available in your country', 'PLATFORM_BLOCKED'],
  ])('%s -> %s', (stderr, expected) => {
    const e = classifyYtdlpError(stderr);
    expect(e.code).toBe(expected);
    expect(e.message).not.toContain('ERROR:');
    expect(e.message).not.toMatch(/youtube/i);
  });
});

// ---- Format selection ----------------------------------------------------------------------------------------

const f = (o: Partial<YtdlpFormat> & { format_id: string }): YtdlpFormat => ({ protocol: 'https', ext: 'mp4', ...o });

describe('generic format protections', () => {
  it('never selects DRM-protected streams', () => {
    const s = selectFormats('facebook', [
      f({ format_id: 'drm', vcodec: 'avc1', acodec: 'mp4a', width: 3840, height: 2160, has_drm: true }),
      f({ format_id: 'hd', vcodec: 'avc1', acodec: 'mp4a', width: 1280, height: 720 }),
    ]);
    expect(s.video.format_id).toBe('hd');
    expect(() => selectFormats('facebook', [f({ format_id: 'drm', vcodec: 'avc1', acodec: 'mp4a', width: 1920, height: 1080, has_drm: true })])).toThrowError(AppError);
  });

  it('prefers SDR over HDR at the same resolution', () => {
    const s = selectFormats('instagram', [
      f({ format_id: 'hdr', vcodec: 'hvc1', acodec: 'none', width: 1080, height: 1920, dynamic_range: 'HDR10', vbr: 9000 }),
      f({ format_id: 'sdr', vcodec: 'avc1', acodec: 'none', width: 1080, height: 1920, dynamic_range: 'SDR', vbr: 6000 }),
      f({ format_id: 'a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 128 }),
    ]);
    expect(s.formatSpec).toBe('sdr,a');
  });
});

// Shaped after real yt-dlp output for an X video post (Nov 2026): progressive MP4s without codec labels.
const xFormats: YtdlpFormat[] = [
  f({ format_id: 'hls-audio-128000-Audio', protocol: 'm3u8_native', vcodec: 'none', acodec: null }),
  f({ format_id: 'http-832', vcodec: null, acodec: null, width: 640, height: 360, tbr: 832, url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/640x360/a.mp4' }),
  f({ format_id: 'hls-628', protocol: 'm3u8_native', vcodec: 'avc1.4D401E', acodec: 'none', width: 640, height: 360, tbr: 628 }),
  f({ format_id: 'http-2176', vcodec: null, acodec: null, width: 1280, height: 720, tbr: 2176, url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/1280x720/b.mp4' }),
  f({ format_id: 'hls-1161', protocol: 'm3u8_native', vcodec: 'avc1.640020', acodec: 'none', width: 1280, height: 720, tbr: 1161 }),
];

describe('X format selection', () => {
  it('probes the progressive MP4s (X video CDN only) and keeps the highest one with its own audio', async () => {
    const formats = xFormats.map((x) => ({ ...x }));
    const prober = { probeRemote: vi.fn(async (_url: string) => ({ videoCodec: 'h264', audioCodec: 'aac', width: 1280, height: 720, fps: 30, durationSec: 46.3 })) };
    await enrichUnknownFormats('x', formats, prober, { resolver: async () => ['151.101.0.158'] });
    expect(prober.probeRemote.mock.calls.map((c) => c[0])).toEqual([
      'https://video.twimg.com/ext_tw_video/1/pu/vid/1280x720/b.mp4',
      'https://video.twimg.com/ext_tw_video/1/pu/vid/640x360/a.mp4',
    ]);
    const s = selectFormats('x', formats);
    expect(s.formatSpec).toBe('http-2176');
    expect(s).toMatchObject({ audioExpected: true, needsVideoTranscode: false });
  });

  it('without probe results, merges the best HLS video with its HLS audio instead of saving a silent video', () => {
    const s = selectFormats('x', xFormats);
    expect(s.formatSpec).toBe('hls-1161,hls-audio-128000-Audio');
  });

  it('animated GIF posts (one silent MP4) are saved as is', () => {
    const s = selectFormats('x', [f({ format_id: 'http', vcodec: 'h264', acodec: 'none', width: 498, height: 280 })]);
    expect(s).toMatchObject({ formatSpec: 'http', audioOffered: false });
  });

  it('only probes allow-listed X media hosts', () => {
    expect(isProbeableCdnUrl('x', 'https://video.twimg.com/a.mp4')).toBe(true);
    expect(isProbeableCdnUrl('x', 'https://twimg.com.evil.io/a.mp4')).toBe(false);
    expect(isProbeableCdnUrl('x', 'https://rr1---sn-abc.googlevideo.com/videoplayback')).toBe(false);
  });
});

// ---- Duration limit --------------------------------------------------------------------------------------------

function ctxFor(url: string, dir: string): JobContext {
  return { id: '11111111-1111-4111-8111-111111111111', dir, parsed: parseVideoUrl(url), signal: new AbortController().signal, update: () => undefined, setMeta: () => undefined };
}

function tools(info: Record<string, unknown>, opts: { outputDuration?: number; formats?: YtdlpFormat[]; remoteDuration?: number; item?: { index: number; count: number } } = {}) {
  const formats = opts.formats ?? [
    f({ format_id: '137', vcodec: 'avc1.640028', acodec: 'none', width: 1920, height: 1080, fps: 30, filesize: 1000 }),
    f({ format_id: '140', vcodec: 'none', acodec: 'mp4a.40.2', abr: 129, filesize: 100 }),
  ];
  const ytdlp = {
    probe: vi.fn(async (_p: string, _u: string, dir: string) => {
      const infoPath = path.join(dir, 'info.json');
      await fs.writeFile(infoPath, '{}');
      return { info: { id: '1349365911120195585', title: 'Clip', formats: formats as never, ...info }, infoPath, ...(opts.item ? { item: opts.item } : {}) };
    }),
    download: vi.fn(async (_i: string, spec: string, dir: string) => {
      const files = new Map<string, string>();
      for (const id of spec.split(',')) {
        const p = path.join(dir, `stream-${id}.mp4`);
        await fs.writeFile(p, 'x');
        files.set(id, p);
      }
      return files;
    }),
  };
  const ffmpeg = {
    probe: vi.fn(async (file: string) => ({
      width: 1920,
      height: 1080,
      displayWidth: 1920,
      displayHeight: 1080,
      fps: 30,
      videoCodec: file.includes('stream-140') ? 'none' : 'h264',
      audioCodec: 'aac',
      durationSec: file.includes('DownloadPunk_') ? (opts.outputDuration ?? Number(info.duration ?? 10)) : 10,
    })),
    finalize: vi.fn(async (_i: unknown, output: string) => fs.writeFile(output, Buffer.alloc(1024))),
    probeRemote: vi.fn(async () => (opts.remoteDuration ? { videoCodec: 'h264', audioCodec: 'none', width: 498, height: 280, durationSec: opts.remoteDuration } : null)),
  };
  return { ytdlp, ffmpeg };
}

const X_POST = 'https://x.com/NASA/status/1349365911120195585';
const run = async (t: ReturnType<typeof tools>, url = X_POST, max?: number) =>
  createPipeline({ ...t, maxFileSizeBytes: 1e9, ...(max ? { maxVideoDurationSec: max } : {}) })(ctxFor(url, await tempRoot()));

describe('maximum duration (X)', () => {
  it.each([299, 300])('%i s is accepted', async (duration) => {
    const t = tools({ duration });
    await expect(run(t)).resolves.toMatchObject({ durationSec: duration });
    expect(t.ytdlp.download).toHaveBeenCalledTimes(1);
  });

  it.each([301, 3600])('%i s is rejected before any media download or FFmpeg work', async (duration) => {
    const t = tools({ duration });
    await expect(run(t)).rejects.toMatchObject({ code: 'VIDEO_TOO_LONG', message: expect.stringContaining('Maximum supported length: 5:00.') });
    expect(t.ytdlp.download).not.toHaveBeenCalled();
    expect(t.ffmpeg.finalize).not.toHaveBeenCalled();
  });

  it('shows the real length in the message', async () => {
    await expect(run(tools({ duration: 754 }))).rejects.toThrowError(
      'DownloadPunk currently supports videos up to 5 minutes long. Video length: 12:34. Maximum supported length: 5:00.',
    );
  });

  it('never shows an over-limit length as 5:00', () => {
    expect(videoTooLong(300.4, 300).message).toContain('Video length: 5:01.');
    expect(formatClock(3754)).toBe('1:02:34');
  });

  it('rejects safely when the duration is unknown', async () => {
    const t = tools({ duration: undefined });
    await expect(run(t)).rejects.toMatchObject({ code: 'DURATION_UNKNOWN', message: expect.stringContaining('Videos from X can be up to 5 minutes long.') });
    expect(t.ytdlp.download).not.toHaveBeenCalled();
  });

  it('X GIFs without metadata duration use the length read from the stream header', async () => {
    const gif = [f({ format_id: 'http', vcodec: null, acodec: null, width: 498, height: 280, url: 'https://video.twimg.com/tweet_video/a.mp4' })];
    const t = tools({ duration: undefined }, { formats: gif, remoteDuration: 4.2, outputDuration: 4.2 });
    await expect(run(t, 'https://x.com/a/status/1349365911120195585')).resolves.toMatchObject({ durationSec: 4.2 });
  });

  it('applies to t.co-style and /i/ links too, and honours a configured limit', async () => {
    await expect(run(tools({ duration: 301 }), 'https://x.com/i/status/1349365911120195585')).rejects.toMatchObject({ code: 'VIDEO_TOO_LONG' });
    await expect(run(tools({ duration: 500 }), X_POST, 600)).resolves.toBeDefined();
    await expect(run(tools({ duration: 90 }), X_POST, 60)).rejects.toThrowError(/up to 1 minute long. Video length: 1:30. Maximum supported length: 1:00./);
  });

  it('verifies the finished file as a safeguard', async () => {
    const t = tools({ duration: 290 }, { outputDuration: 420 });
    await expect(run(t)).rejects.toMatchObject({ code: 'VIDEO_TOO_LONG' });
  });

  it.each(['is_live', 'is_upcoming', 'post_live'])('rejects live_status=%s before downloading', async (live_status) => {
    const t = tools({ duration: 60, live_status });
    await expect(run(t)).rejects.toMatchObject({ code: 'LIVE_UNSUPPORTED' });
    expect(t.ytdlp.download).not.toHaveBeenCalled();
  });

  it('leaves Instagram, TikTok and Facebook without a duration limit', async () => {
    for (const url of ['https://www.instagram.com/reel/CDUMkliABpa/', 'https://www.tiktok.com/@nasa/video/7600000000000000001', 'https://www.facebook.com/reel/1111222233334444']) {
      await expect(run(tools({ duration: 3600 }), url)).resolves.toBeDefined();
      await expect(run(tools({ duration: undefined }), url)).resolves.toBeDefined();
    }
  });

  it('reports which video of a multi-video X post was saved', async () => {
    const r = await run(tools({ duration: 60 }, { item: { index: 1, count: 2 } }), 'https://x.com/a/status/1600649710662213632');
    expect(r.item).toEqual({ index: 1, count: 2 });
  });
});
