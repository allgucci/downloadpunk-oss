import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/errors.js';
import type { JobContext } from '../src/jobs/jobManager.js';
import { createPipeline } from '../src/jobs/pipeline.js';
import { NoRedirectError } from '../src/net/resolveShortUrl.js';
import { parseVideoUrl } from '../src/platforms/detect.js';
import { runProcess } from '../src/util/process.js';
import { tempRoot } from './helpers.js';

function ctxFor(url: string, dir: string): JobContext & { statuses: string[] } {
  const statuses: string[] = [];
  return {
    id: '11111111-1111-4111-8111-111111111111',
    dir,
    parsed: parseVideoUrl(url),
    signal: new AbortController().signal,
    update: (s) => statuses.push(s),
    setMeta: () => undefined,
    statuses,
  };
}

function fakeTools(opts: { videoCodec?: string; audioCodec?: string; formats?: unknown[]; probeError?: AppError } = {}) {
  const ytdlp = {
    probe: vi.fn(async (_platform: string, _url: string, dir: string) => {
      if (opts.probeError) throw opts.probeError;
      const infoPath = path.join(dir, 'info.json');
      await fs.writeFile(infoPath, '{}');
      return {
        info: {
          id: '7600000000000000001',
          title: 'Test clip',
          duration: 10,
          formats: (opts.formats as never) ?? [
            { format_id: 'v', vcodec: 'avc1', acodec: 'none', width: 1080, height: 1920, protocol: 'https', filesize: 1000 },
            { format_id: 'a', vcodec: 'none', acodec: 'mp4a.40.2', protocol: 'https', filesize: 100 },
          ],
        },
        infoPath,
      };
    }),
    download: vi.fn(async (_info: string, spec: string, dir: string) => {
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
      width: 1080,
      height: 1920,
      displayWidth: 1080,
      displayHeight: 1920,
      fps: 30,
      videoCodec: file.includes('stream-a') ? 'none' : (opts.videoCodec ?? 'h264'),
      audioCodec: opts.audioCodec ?? 'aac',
      durationSec: 10,
    })),
    finalize: vi.fn(async (_i: unknown, output: string, _plan: unknown) => {
      await fs.writeFile(output, Buffer.alloc(2048));
    }),
    probeRemote: vi.fn(async () => null),
  };
  return { ytdlp, ffmpeg };
}

describe('processing pipeline', () => {
  it('downloads separate streams, merges without re-encoding and reports verified output', async () => {
    const dir = await tempRoot();
    const { ytdlp, ffmpeg } = fakeTools();
    const run = createPipeline({ ytdlp, ffmpeg, maxFileSizeBytes: 10_000 });
    const result = await run(ctxFor('https://www.instagram.com/reel/CDUMkliABpa/', dir));
    expect(ytdlp.download.mock.calls[0]![1]).toBe('v,a');
    expect(ffmpeg.finalize.mock.calls[0]![2]).toMatchObject({ transcodeVideo: false, transcodeAudio: false, videoCodec: 'h264' });
    expect(result).toMatchObject({ width: 1080, height: 1920, sizeBytes: 2048, reencoded: { video: false, audio: false } });
    expect(result.fileName).toBe('DownloadPunk_instagram_CDUMkliABpa.mp4');
    // Intermediate files are removed; only the final MP4 remains.
    expect(await fs.readdir(dir)).toEqual([result.fileName]);
  });

  it('converts only when the real codec is not iPhone compatible', async () => {
    const dir = await tempRoot();
    const { ytdlp, ffmpeg } = fakeTools({ videoCodec: 'vp9', audioCodec: 'opus' });
    await createPipeline({ ytdlp, ffmpeg, maxFileSizeBytes: 10_000 })(ctxFor('https://www.facebook.com/reel/1234567890123', dir));
    expect(ffmpeg.finalize.mock.calls[0]![2]).toMatchObject({ transcodeVideo: true, transcodeAudio: true });
  });

  it('refuses videos whose estimated size exceeds the limit before downloading', async () => {
    const dir = await tempRoot();
    const { ytdlp, ffmpeg } = fakeTools();
    await expect(createPipeline({ ytdlp, ffmpeg, maxFileSizeBytes: 500 })(ctxFor('https://www.instagram.com/reel/CDUMkliABpa/', dir))).rejects.toMatchObject({ code: 'TOO_LARGE' });
    expect(ytdlp.download).not.toHaveBeenCalled();
  });

  it('falls back to yt-dlp short-link handling only when there was no HTTP redirect', async () => {
    const dir = await tempRoot();
    const { ytdlp, ffmpeg } = fakeTools();
    const resolve = vi.fn(async () => {
      throw new NoRedirectError();
    });
    await createPipeline({ ytdlp, ffmpeg, maxFileSizeBytes: 10_000, resolve })(ctxFor('https://vm.tiktok.com/ZMabc123/', dir));
    expect(ytdlp.probe.mock.calls[0]![1]).toBe('https://vm.tiktok.com/ZMabc123/');
  });

  it('never bypasses security rejections from redirect resolution', async () => {
    const dir = await tempRoot();
    const { ytdlp, ffmpeg } = fakeTools();
    const resolve = vi.fn(async () => {
      throw new AppError('REDIRECT_REJECTED', 'nope');
    });
    await expect(createPipeline({ ytdlp, ffmpeg, maxFileSizeBytes: 10_000, resolve })(ctxFor('https://fb.watch/abcDEF123/', dir))).rejects.toMatchObject({ code: 'REDIRECT_REJECTED' });
    expect(ytdlp.probe).not.toHaveBeenCalled();
  });

  it('passes the resolved canonical Facebook reel URL to yt-dlp', async () => {
    const dir = await tempRoot();
    const { ytdlp, ffmpeg } = fakeTools();
    const resolve = vi.fn(async () => parseVideoUrl('https://www.facebook.com/reel/1111222233334444/?fs=e&mibextid=wwXIfr'));
    await createPipeline({ ytdlp, ffmpeg, maxFileSizeBytes: 10_000, resolve })(ctxFor('https://www.facebook.com/share/r/1AbCdEfGhI/?mibextid=wwXIfr', dir));
    expect(ytdlp.probe.mock.calls[0]!.slice(0, 2)).toEqual(['facebook', 'https://www.facebook.com/reel/1111222233334444']);
  });

  it('does not hand unresolved Facebook share links to yt-dlp', async () => {
    const dir = await tempRoot();
    const { ytdlp, ffmpeg } = fakeTools();
    const resolve = vi.fn(async () => {
      throw new AppError('RESOLVE_FAILED', 'no redirect');
    });
    await expect(createPipeline({ ytdlp, ffmpeg, maxFileSizeBytes: 10_000, resolve })(ctxFor('https://www.facebook.com/share/r/1AbCdEfGhI/', dir))).rejects.toMatchObject({ code: 'RESOLVE_FAILED' });
    expect(ytdlp.probe).not.toHaveBeenCalled();
  });

  it('never reports an accepted link as UNSUPPORTED_URL when the extractor rejects it', async () => {
    const unsupported = new AppError('UNSUPPORTED_URL', 'That link is not a supported video link.');
    const noRedirect = vi.fn(async () => {
      throw new NoRedirectError();
    });
    const short = fakeTools({ probeError: unsupported });
    await expect(
      createPipeline({ ytdlp: short.ytdlp, ffmpeg: short.ffmpeg, maxFileSizeBytes: 10_000, resolve: noRedirect })(ctxFor('https://vm.tiktok.com/ZMabc123/', await tempRoot())),
    ).rejects.toMatchObject({ code: 'RESOLVE_FAILED' });
    const canonical = fakeTools({ probeError: unsupported });
    await expect(
      createPipeline({ ytdlp: canonical.ytdlp, ffmpeg: canonical.ffmpeg, maxFileSizeBytes: 10_000 })(ctxFor('https://www.facebook.com/reel/1111222233334444', await tempRoot())),
    ).rejects.toMatchObject({ code: 'EXTRACTION_FAILED' });
  });

  it('propagates classified extraction errors', async () => {
    const dir = await tempRoot();
    const { ytdlp, ffmpeg } = fakeTools({ probeError: new AppError('PRIVATE_OR_LOGIN_REQUIRED', 'private') });
    await expect(createPipeline({ ytdlp, ffmpeg, maxFileSizeBytes: 10_000 })(ctxFor('https://www.instagram.com/p/BQ0eAlwhDrw/', dir))).rejects.toMatchObject({ code: 'PRIVATE_OR_LOGIN_REQUIRED' });
  });
});

/**
 * Tools with per-file probe results. `audioIn` lists format ids whose downloaded file contains audio; the output
 * contains audio when an input with audio was passed to finalize (unless `dropAudioOnMerge`).
 */
function audioTools(opts: {
  formats: unknown[];
  audioIn: string[];
  failDownload?: (spec: string) => AppError | undefined;
  omitFromDownload?: string[];
  dropAudioOnMerge?: boolean;
}) {
  const fileFormat = (file: string) => path.basename(file).replace(/^stream-/, '').replace(/\.mp4$/, '');
  let outputHasAudio = false;
  let outputVideo = '';
  const ytdlp = {
    probe: vi.fn(async (_p: string, _u: string, dir: string) => {
      const infoPath = path.join(dir, 'info.json');
      await fs.writeFile(infoPath, '{}');
      return { info: { id: 'DaBcDeFgHiJ', title: 'Reel', duration: 14, formats: opts.formats as never }, infoPath };
    }),
    download: vi.fn(async (_info: string, spec: string, dir: string) => {
      const err = opts.failDownload?.(spec);
      if (err) throw err;
      const files = new Map<string, string>();
      for (const id of spec.split(',')) {
        if (opts.omitFromDownload?.includes(id)) continue;
        const p = path.join(dir, `stream-${id}.mp4`);
        await fs.writeFile(p, 'x');
        files.set(id, p);
      }
      return files;
    }),
  };
  const ffmpeg = {
    probe: vi.fn(async (file: string) => {
      const id = fileFormat(file);
      const isOutput = file.includes('DownloadPunk_');
      const isAudioOnly = id.endsWith('a') && id.startsWith('dash');
      const height = (isOutput ? outputVideo : id) === 'low' ? 960 : 1280;
      return {
        width: 720,
        height,
        displayWidth: height === 960 ? 540 : 720,
        displayHeight: height,
        fps: 24,
        videoCodec: isAudioOnly ? 'none' : 'h264',
        audioCodec: (isOutput ? outputHasAudio : opts.audioIn.includes(id)) ? 'aac' : undefined,
        durationSec: 14,
      };
    }),
    finalize: vi.fn(async (input: { video: string; audio?: string }, output: string) => {
      const inputs = [input.video, input.audio].filter(Boolean) as string[];
      outputVideo = fileFormat(input.video);
      outputHasAudio = !opts.dropAudioOnMerge && inputs.some((f) => opts.audioIn.includes(fileFormat(f)));
      await fs.writeFile(output, Buffer.alloc(1024));
    }),
    probeRemote: vi.fn(async () => null),
  };
  return { ytdlp, ffmpeg };
}

const fmt = (o: Record<string, unknown>) => ({ protocol: 'https', ext: 'mp4', ...o });
const igSplit = [
  fmt({ format_id: 'dash-1080v', vcodec: 'avc1.640028', acodec: 'none', width: 1080, height: 1920, tbr: 2500 }),
  fmt({ format_id: 'low', vcodec: 'h264', acodec: 'aac', width: 540, height: 960, vbr: 700 }),
  fmt({ format_id: 'dash-a', vcodec: 'none', acodec: 'mp4a.40.5', abr: 70 }),
];
const igMuted = [
  fmt({ format_id: '0', vcodec: 'h264', acodec: 'none', width: 720, height: 1280 }),
  fmt({ format_id: 'dash-v', vcodec: 'vp09.00.31.08', acodec: 'none', width: 720, height: 1280, tbr: 536 }),
];
const REEL = 'https://www.instagram.com/reel/DaBcDeFgHiJ/?gwpx=QUJDREVGR0hJSktM';

describe('audio handling', () => {
  it('merges the highest-resolution video with its separate audio and reports audio present', async () => {
    const t = audioTools({ formats: igSplit, audioIn: ['dash-a', 'low'] });
    const r = await createPipeline({ ...t, maxFileSizeBytes: 1e9 })(ctxFor(REEL, await tempRoot()));
    expect(t.ytdlp.download).toHaveBeenCalledTimes(1);
    expect(t.ffmpeg.finalize.mock.calls[0]![0]).toMatchObject({ audio: expect.stringContaining('stream-dash-a') });
    expect(r).toMatchObject({ audioStatus: 'present', audioCodec: 'aac', sourceFormat: 'dash-1080v,dash-a' });
    expect(r.audioFallback).toBeUndefined();
  });

  it('keeps the embedded audio of a complete stream without merging another track', async () => {
    const t = audioTools({ formats: [fmt({ format_id: '1', vcodec: 'h264', acodec: 'aac', width: 720, height: 1280 })], audioIn: ['1'] });
    const r = await createPipeline({ ...t, maxFileSizeBytes: 1e9 })(ctxFor(REEL, await tempRoot()));
    expect(t.ffmpeg.finalize.mock.calls[0]![0]).toEqual({ video: expect.stringContaining('stream-1'), audio: undefined });
    expect(r.audioStatus).toBe('present');
  });

  it('falls back to a lower-resolution stream with sound when the separate audio download fails', async () => {
    const t = audioTools({
      formats: igSplit,
      audioIn: ['dash-a', 'low'],
      failDownload: (spec) => (spec.includes('dash-a') ? new AppError('UNAVAILABLE', 'HTTP Error 403') : undefined),
    });
    const r = await createPipeline({ ...t, maxFileSizeBytes: 1e9 })(ctxFor(REEL, await tempRoot()));
    expect(t.ytdlp.download.mock.calls.map((c) => c[1])).toEqual(['dash-1080v,dash-a', 'low']);
    expect(r).toMatchObject({ audioStatus: 'present', audioFallback: true, height: 960, sourceFormat: 'low' });
  });

  it('falls back when yt-dlp reports success but the audio file is missing', async () => {
    const t = audioTools({ formats: igSplit, audioIn: ['dash-a', 'low'], omitFromDownload: ['dash-a'] });
    const r = await createPipeline({ ...t, maxFileSizeBytes: 1e9 })(ctxFor(REEL, await tempRoot()));
    expect(r).toMatchObject({ audioStatus: 'present', audioFallback: true });
  });

  it('delivers video only and says the audio could not be retrieved when no complete stream exists', async () => {
    const t = audioTools({
      formats: [igSplit[0], igSplit[2]],
      audioIn: ['dash-a'],
      omitFromDownload: ['dash-a'],
    });
    const r = await createPipeline({ ...t, maxFileSizeBytes: 1e9 })(ctxFor(REEL, await tempRoot()));
    expect(t.ytdlp.download).toHaveBeenCalledTimes(1); // the already downloaded video is reused
    expect(r).toMatchObject({ audioStatus: 'retrieval-failed', audioCodec: undefined, height: 1280 });
  });

  it('never treats Instagram withholding audio as proof that the original is silent', async () => {
    const t = audioTools({ formats: igMuted, audioIn: [] });
    const r = await createPipeline({ ...t, maxFileSizeBytes: 1e9 })(ctxFor(REEL, await tempRoot()));
    expect(r).toMatchObject({ audioStatus: 'unavailable', audioCodec: undefined });
  });

  it('reports merge-failed when the inputs had audio but the output does not', async () => {
    const t = audioTools({ formats: igSplit, audioIn: ['dash-a'], dropAudioOnMerge: true });
    const r = await createPipeline({ ...t, maxFileSizeBytes: 1e9 })(ctxFor(REEL, await tempRoot()));
    expect(r.audioStatus).toBe('merge-failed');
  });

  it('reports retrieval-failed when metadata promised audio but the downloaded stream has none', async () => {
    const t = audioTools({ formats: [fmt({ format_id: '1', vcodec: 'h264', acodec: 'aac', width: 720, height: 1280 })], audioIn: [] });
    const r = await createPipeline({ ...t, maxFileSizeBytes: 1e9 })(ctxFor(REEL, await tempRoot()));
    expect(r.audioStatus).toBe('retrieval-failed');
  });

  it('keeps "no audio" for TikTok/Facebook videos the platform reports as silent', async () => {
    const silent = [fmt({ format_id: 'hd', vcodec: 'h264', acodec: 'none', width: 720, height: 1280 })];
    const t = audioTools({ formats: silent, audioIn: [] });
    const r = await createPipeline({ ...t, maxFileSizeBytes: 1e9 })(ctxFor('https://www.facebook.com/reel/1111222233334444', await tempRoot()));
    expect(r.audioStatus).toBe('none');
  });

  it('does not apply the Instagram audio fallback to Facebook (a failed audio download still fails the job)', async () => {
    const t = audioTools({
      formats: igSplit,
      audioIn: ['dash-a', 'low'],
      failDownload: (spec) => (spec.includes('dash-a') ? new AppError('UNAVAILABLE', 'HTTP Error 403') : undefined),
    });
    await expect(createPipeline({ ...t, maxFileSizeBytes: 1e9 })(ctxFor('https://www.facebook.com/reel/1111222233334444', await tempRoot()))).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(t.ytdlp.download).toHaveBeenCalledTimes(1);
  });

  it('does not retry after a timeout or size-limit failure', async () => {
    const t = audioTools({ formats: igSplit, audioIn: ['dash-a', 'low'], failDownload: () => new AppError('TOO_LARGE', 'big') });
    await expect(createPipeline({ ...t, maxFileSizeBytes: 1e9 })(ctxFor(REEL, await tempRoot()))).rejects.toMatchObject({ code: 'TOO_LARGE' });
    expect(t.ytdlp.download).toHaveBeenCalledTimes(1);
  });
});

describe('ffmpeg audio mapping (real ffmpeg)', () => {
  const ffmpegPath = process.env.FFMPEG_PATH ?? 'ffmpeg';
  const ffprobePath = process.env.FFPROBE_PATH ?? 'ffprobe';

  it('merges separate video/audio into one MP4 with exactly one synchronised audio track', async (t) => {
    const available = await runProcess(ffmpegPath, ['-version'], { timeoutMs: 10_000 }).then((r) => r.code === 0).catch(() => false);
    if (!available) return t.skip();
    const dir = await tempRoot();
    const video = path.join(dir, 'v.mp4');
    const audio = path.join(dir, 'a.m4a');
    const out = path.join(dir, 'out.mp4');
    // Video that already carries its own *silent* audio track, plus a separate audible 2 s AAC track.
    await runProcess(ffmpegPath, ['-y', '-f', 'lavfi', '-i', 'testsrc=size=320x568:rate=24:duration=2', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', '2', video], { timeoutMs: 60_000 });
    await runProcess(ffmpegPath, ['-y', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=2', '-c:a', 'aac', audio], { timeoutMs: 60_000 });
    const { Ffmpeg } = await import('../src/media/ffmpeg.js');
    const ff = new Ffmpeg(ffmpegPath, ffprobePath, 60_000);
    await ff.finalize({ video, audio }, out, { transcodeVideo: false, transcodeAudio: false, videoCodec: 'h264', durationSec: 2 });
    const r = await runProcess(ffprobePath, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,duration', '-of', 'json', out], { timeoutMs: 30_000 });
    const streams = (JSON.parse(r.stdout) as { streams: { codec_type: string; codec_name: string; duration: string }[] }).streams;
    expect(streams.map((s) => `${s.codec_type}:${s.codec_name}`).sort()).toEqual(['audio:aac', 'video:h264']);
    const [v, a] = ['video', 'audio'].map((k) => Number(streams.find((s) => s.codec_type === k)!.duration));
    expect(Math.abs(v! - a!)).toBeLessThan(0.1);
    // The output carries the separate audible track, not the video's own silent one (silence is about -91 dB).
    const vol = await runProcess(ffmpegPath, ['-hide_banner', '-i', out, '-map', '0:a', '-af', 'volumedetect', '-f', 'null', '-'], { timeoutMs: 30_000 });
    const mean = Number(/mean_volume: (-?[\d.]+) dB/.exec(vol.stderr)?.[1]);
    expect(mean).toBeGreaterThan(-40);
  });
});

describe('process runner', () => {
  it('passes arguments verbatim without a shell (no command injection)', async () => {
    const evil = '$(echo pwned); `echo pwned` && echo pwned | cat';
    const r = await runProcess(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', evil], { timeoutMs: 10_000 });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(evil);
  });

  it('kills processes that exceed the timeout', async () => {
    const started = Date.now();
    const r = await runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { timeoutMs: 300 });
    expect(r.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('caps captured output', async () => {
    const r = await runProcess(process.execPath, ['-e', 'process.stdout.write("x".repeat(100000))'], { timeoutMs: 10_000, maxStdoutBytes: 1000 });
    expect(r.stdout.length).toBe(1000);
    expect(r.stdoutTruncated).toBe(true);
  });

  it('aborts on signal', async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 100);
    const r = await runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { timeoutMs: 10_000, signal: ac.signal });
    expect(r.aborted).toBe(true);
  });
});

/**
 * Instagram fallback through the owner's own session. `primary` / `session` describe what each probe returns:
 * an AppError (thrown) or a format list.
 */
function sessionTools(opts: { primary: AppError | unknown[]; session?: AppError | unknown[]; audioIn: string[]; sessionCookiesRejected?: boolean }) {
  const base = audioTools({ formats: [], audioIn: opts.audioIn });
  const probe = vi.fn(async (_p: string, _u: string, dir: string, _s?: AbortSignal, o: { cookiesFile?: string; infoName?: string } = {}) => {
    const outcome = o.cookiesFile ? opts.session : opts.primary;
    if (outcome instanceof AppError) throw outcome;
    if (!outcome) throw new Error('unexpected probe');
    const infoPath = path.join(dir, o.infoName ?? 'info.json');
    await fs.writeFile(infoPath, '{}');
    return {
      info: { id: 'DzYxWvUtSrQ', title: 'Reel', duration: 14, formats: outcome as never },
      infoPath,
      ...(o.cookiesFile && opts.sessionCookiesRejected ? { cookiesRejected: true } : {}),
    };
  });
  return { ytdlp: { probe, download: base.ytdlp.download }, ffmpeg: base.ffmpeg };
}

const AGE_GATE = new AppError('AGE_RESTRICTED', 'age', { detail: "ERROR: [Instagram] DzYxWvUtSrQ: This content isn't available to everyone" });
const AGE_REEL = 'https://www.instagram.com/reel/DzYxWvUtSrQ/?avpt=TU5PUFFSU1RVVldY';
const igWithAudio = [fmt({ format_id: '1', vcodec: 'h264', acodec: 'aac', width: 720, height: 1280 })];
const SESSION = '/secret/instagram-session.txt';

function logs() {
  const lines: string[] = [];
  const log = (m: string) => lines.push(m);
  const diag = () => lines.filter((l) => l.includes(' diag ')).map((l) => JSON.parse(l.slice(l.indexOf(' diag ') + 6)) as Record<string, unknown>);
  return { lines, log, diag };
}

describe('Instagram extraction fallback (owner session, opt-in)', () => {
  it('age-restricted without a configured session: clear AGE_RESTRICTED error, one extractor call, diagnostics logged', async () => {
    const t = sessionTools({ primary: AGE_GATE, audioIn: ['1'] });
    const l = logs();
    await expect(createPipeline({ ...t, maxFileSizeBytes: 1e9, log: l.log })(ctxFor(AGE_REEL, await tempRoot()))).rejects.toMatchObject({
      code: 'AGE_RESTRICTED',
      message: expect.stringContaining('Instagram has marked this video as age-restricted'),
    });
    expect(t.ytdlp.probe).toHaveBeenCalledTimes(1);
    expect(t.ytdlp.probe.mock.calls[0]![1]).toBe('https://www.instagram.com/reel/DzYxWvUtSrQ/'); // sharing parameter removed
    expect(l.diag()).toEqual([
      expect.objectContaining({
        platform: 'instagram',
        id: 'DzYxWvUtSrQ',
        extractor: 'yt-dlp',
        session: 'logged-out',
        stage: 'extract',
        metadata: false,
        fallback: { reason: 'age-restricted', result: 'not-configured' },
        outcome: 'failed',
        error: 'AGE_RESTRICTED',
        detail: expect.stringContaining('available to everyone'),
        durationMs: expect.any(Number),
      }),
    ]);
  });

  it('age-restricted with the owner session: retries once as that account and prepares the video', async () => {
    const t = sessionTools({ primary: AGE_GATE, session: igWithAudio, audioIn: ['1'] });
    const l = logs();
    const r = await createPipeline({ ...t, maxFileSizeBytes: 1e9, instagramCookiesFile: SESSION, log: l.log })(ctxFor(AGE_REEL, await tempRoot()));
    expect(t.ytdlp.probe).toHaveBeenCalledTimes(2);
    expect(t.ytdlp.probe.mock.calls[1]![4]).toEqual({ cookiesFile: SESSION, infoName: 'info-session.json' });
    expect(r).toMatchObject({ audioStatus: 'present', audioCodec: 'aac' });
    expect(l.diag()[0]).toMatchObject({ session: 'instagram-session', fallback: { reason: 'age-restricted', result: 'ok' }, outcome: 'ready', stage: 'validate' });
    expect(l.lines.join('\n')).not.toContain(SESSION); // the cookie file path is never logged
  });

  it('a failed or rejected owner session reports the age restriction accurately', async () => {
    const failed = sessionTools({ primary: AGE_GATE, session: AGE_GATE, audioIn: [] });
    await expect(createPipeline({ ...failed, maxFileSizeBytes: 1e9, instagramCookiesFile: SESSION })(ctxFor(AGE_REEL, await tempRoot()))).rejects.toMatchObject({
      code: 'AGE_RESTRICTED',
      message: expect.stringContaining('could not open it either'),
    });
    const rejected = sessionTools({ primary: AGE_GATE, session: igWithAudio, audioIn: ['1'], sessionCookiesRejected: true });
    const l = logs();
    await expect(
      createPipeline({ ...rejected, maxFileSizeBytes: 1e9, instagramCookiesFile: SESSION, log: l.log })(ctxFor(AGE_REEL, await tempRoot())),
    ).rejects.toMatchObject({ code: 'AGE_RESTRICTED' });
    expect(l.diag()[0]!.fallback).toEqual({ reason: 'age-restricted', result: 'failed:AGE_RESTRICTED:session-rejected' });
  });

  it('flags an HTTP 401 from Instagram (real response to an invalid session) as a rejected session', async () => {
    const unauthorized = new AppError('EXTRACTION_FAILED', 'x', { detail: 'ERROR: [Instagram] DzYxWvUtSrQ: Video info extraction failed: HTTP Error 401: Unauthorized' });
    const t = sessionTools({ primary: AGE_GATE, session: unauthorized, audioIn: [] });
    const l = logs();
    await expect(createPipeline({ ...t, maxFileSizeBytes: 1e9, instagramCookiesFile: SESSION, log: l.log })(ctxFor(AGE_REEL, await tempRoot()))).rejects.toMatchObject({
      code: 'AGE_RESTRICTED',
      message: expect.stringContaining('could not open it either'),
    });
    expect(l.diag()[0]!.fallback).toEqual({ reason: 'age-restricted', result: 'failed:EXTRACTION_FAILED:session-rejected' });
  });

  it('never uses the session for private posts or other access errors', async () => {
    for (const err of [new AppError('PRIVATE_OR_LOGIN_REQUIRED', 'private'), new AppError('PLATFORM_BLOCKED', 'blocked'), new AppError('UNAVAILABLE', 'gone')]) {
      const t = sessionTools({ primary: err, session: igWithAudio, audioIn: ['1'] });
      await expect(createPipeline({ ...t, maxFileSizeBytes: 1e9, instagramCookiesFile: SESSION })(ctxFor(AGE_REEL, await tempRoot()))).rejects.toMatchObject({ code: err.code });
      expect(t.ytdlp.probe).toHaveBeenCalledTimes(1);
    }
  });

  it('never uses the Instagram session for TikTok or Facebook', async () => {
    const t = sessionTools({ primary: AGE_GATE, session: igWithAudio, audioIn: ['1'] });
    await expect(
      createPipeline({ ...t, maxFileSizeBytes: 1e9, instagramCookiesFile: SESSION })(ctxFor('https://www.facebook.com/reel/1111222233334444', await tempRoot())),
    ).rejects.toMatchObject({ code: 'AGE_RESTRICTED' });
    expect(t.ytdlp.probe).toHaveBeenCalledTimes(1);
  });

  it('no audio offered to the server: uses the session result only when it has the original audio', async () => {
    const t = sessionTools({ primary: igMuted, session: igWithAudio, audioIn: ['1'] });
    const l = logs();
    const dir = await tempRoot();
    const r = await createPipeline({ ...t, maxFileSizeBytes: 1e9, instagramCookiesFile: SESSION, log: l.log })(ctxFor(REEL, dir));
    expect(r).toMatchObject({ audioStatus: 'present', sourceFormat: '1' });
    expect(l.diag()[0]).toMatchObject({ session: 'instagram-session', fallback: { reason: 'no-audio', result: 'ok' }, formats: { video: 1, audioOnly: 0, withAudio: 1 } });
    expect(await fs.readdir(dir)).toEqual([r.fileName]); // both info files are removed
  });

  it('no audio from the session either: keeps the logged-out result and says audio could not be retrieved', async () => {
    const t = sessionTools({ primary: igMuted, session: igMuted, audioIn: [] });
    const l = logs();
    const dir = await tempRoot();
    const r = await createPipeline({ ...t, maxFileSizeBytes: 1e9, instagramCookiesFile: SESSION, log: l.log })(ctxFor(REEL, dir));
    expect(r.audioStatus).toBe('unavailable');
    expect(l.diag()[0]).toMatchObject({ session: 'logged-out', fallback: { reason: 'no-audio', result: 'no-audio-either' }, audioStatus: 'unavailable' });
    expect(await fs.readdir(dir)).toEqual([r.fileName]);
  });

  it('a failing session probe never costs the logged-out video', async () => {
    const t = sessionTools({ primary: igMuted, session: new AppError('PLATFORM_BLOCKED', 'x'), audioIn: [] });
    const r = await createPipeline({ ...t, maxFileSizeBytes: 1e9, instagramCookiesFile: SESSION })(ctxFor(REEL, await tempRoot()));
    expect(r.audioStatus).toBe('unavailable');
  });

  it('runs no extra extraction when the first result is complete, and none without a session', async () => {
    const complete = sessionTools({ primary: igSplit, session: igWithAudio, audioIn: ['dash-a', 'low'] });
    await createPipeline({ ...complete, maxFileSizeBytes: 1e9, instagramCookiesFile: SESSION })(ctxFor(REEL, await tempRoot()));
    expect(complete.ytdlp.probe).toHaveBeenCalledTimes(1);
    const muted = sessionTools({ primary: igMuted, audioIn: [] });
    const l = logs();
    const r = await createPipeline({ ...muted, maxFileSizeBytes: 1e9, log: l.log })(ctxFor(REEL, await tempRoot()));
    expect(muted.ytdlp.probe).toHaveBeenCalledTimes(1);
    expect(r.audioStatus).toBe('unavailable');
    expect(l.diag()[0]!.fallback).toEqual({ reason: 'no-audio', result: 'not-configured' });
  });

  it('logs the stage where a job failed', async () => {
    const t = audioTools({ formats: igSplit, audioIn: ['dash-a'], failDownload: () => new AppError('TOO_LARGE', 'big') });
    const l = logs();
    await expect(createPipeline({ ...t, maxFileSizeBytes: 1e9, log: l.log })(ctxFor(REEL, await tempRoot()))).rejects.toMatchObject({ code: 'TOO_LARGE' });
    expect(l.diag()[0]).toMatchObject({ stage: 'download', metadata: true, selected: 'dash-1080v,dash-a', formats: { video: 2, audioOnly: 1, withAudio: 1 }, error: 'TOO_LARGE' });
  });
});

describe('per-stage diagnostics', () => {
  function diagOf(lines: string[]) {
    const l = lines.find((x) => x.includes(' diag '))!;
    return JSON.parse(l.slice(l.indexOf(' diag ') + 6)) as Record<string, unknown> & { t: Record<string, number> };
  }

  it('records stage timings, codecs and sizes for a stream copy (no re-encode)', async () => {
    const lines: string[] = [];
    const { ytdlp, ffmpeg } = fakeTools();
    await createPipeline({ ytdlp, ffmpeg, maxFileSizeBytes: 10_000, log: (m) => lines.push(m) })(ctxFor('https://www.instagram.com/reel/CDUMkliABpa/', await tempRoot()));
    const d = diagOf(lines);
    for (const k of ['metadata', 'enrich', 'select', 'download', 'probe', 'merge', 'verify']) expect(d.t[k], k).toEqual(expect.any(Number));
    expect(d.t.encode).toBeUndefined();
    expect(d.codecs).toBe('h264+aac>h264+aac');
    expect(d.reencode).toBeUndefined();
    expect(d.bytes).toEqual({ source: 2, output: 2048 });
    expect(d.durationMs).toEqual(expect.any(Number));
  });

  it('explains a re-encode with the best iPhone-compatible stream offered, and times it as encode', async () => {
    const lines: string[] = [];
    const formats = [
      { format_id: 'v', vcodec: 'vp09.00.40.08', acodec: 'none', width: 1080, height: 1920, protocol: 'https', filesize: 1000 },
      { format_id: 'hd', vcodec: 'avc1.64001f', acodec: 'mp4a.40.2', width: 720, height: 1280, protocol: 'https', filesize: 900 },
      { format_id: 'a', vcodec: 'none', acodec: 'opus', protocol: 'https', filesize: 100 },
    ];
    const { ytdlp, ffmpeg } = fakeTools({ videoCodec: 'vp9', audioCodec: 'opus', formats });
    await createPipeline({ ytdlp, ffmpeg, maxFileSizeBytes: 10_000, log: (m) => lines.push(m) })(ctxFor('https://www.facebook.com/reel/1234567890123', await tempRoot()));
    const d = diagOf(lines);
    expect(d.t.encode).toEqual(expect.any(Number));
    expect(d.t.merge).toBeUndefined();
    expect(d.reencode).toBe('video vp9 1080x1920 not iPhone-compatible (best h264/hevc offered: 720x1280); audio opus not iPhone-compatible');
    expect(d.codecs).toBe('vp9+opus>vp9+opus'); // the fake finalize does not convert; real output codecs are probed
  });

  it('reports separate video and audio transfer times and FFmpeg CPU usage when available', async () => {
    const lines: string[] = [];
    const { ytdlp, ffmpeg } = fakeTools({ videoCodec: 'vp9' });
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    ytdlp.download.mockImplementation(async (_info: string, spec: string, dir: string, _max?: unknown, onProgress?: unknown) => {
      const report = onProgress as (p: { downloadedBytes: number; totalBytes?: number; formatId?: string }) => void;
      const files = new Map<string, string>();
      for (const id of spec.split(',')) {
        report({ downloadedBytes: 0, totalBytes: 10, formatId: id });
        await wait(30);
        report({ downloadedBytes: 10, totalBytes: 10, formatId: id });
        const p = path.join(dir, `stream-${id}.mp4`);
        await fs.writeFile(p, 'x');
        files.set(id, p);
      }
      return files;
    });
    ffmpeg.finalize.mockImplementation(async (_i: unknown, output: string) => {
      await wait(20);
      await fs.writeFile(output, Buffer.alloc(2048));
      return { cpuSec: 0.5, maxThreads: 24 } as never;
    });
    await createPipeline({ ytdlp, ffmpeg, maxFileSizeBytes: 10_000, log: (m) => lines.push(m) })(ctxFor('https://www.facebook.com/reel/1234567890123', await tempRoot()));
    const d = diagOf(lines);
    expect(d.t.videoDownload).toBeGreaterThanOrEqual(20);
    expect(d.t.audioDownload).toBeGreaterThanOrEqual(20);
    expect(d.ffmpegCpu).toEqual({ sec: 0.5, cores: expect.any(Number), threads: 24 });
  });

  it('never logs signed media URLs or tokens in the diagnostics line', async () => {
    const lines: string[] = [];
    const formats = [{ format_id: 'v', vcodec: 'avc1', acodec: 'mp4a.40.2', width: 720, height: 1280, protocol: 'https', filesize: 1000, url: 'https://scontent.cdninstagram.com/v.mp4?oh=SECRET&oe=1' }];
    const { ytdlp, ffmpeg } = fakeTools({ formats });
    await createPipeline({ ytdlp, ffmpeg, maxFileSizeBytes: 10_000, log: (m) => lines.push(m) })(ctxFor('https://www.instagram.com/reel/CDUMkliABpa/', await tempRoot()));
    expect(lines.join('\n')).not.toMatch(/SECRET|oh=|cdninstagram/);
  });
});
