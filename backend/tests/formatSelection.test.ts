import { describe, expect, it } from 'vitest';
import { AppError } from '../src/errors.js';
import { audioCodecFamily, selectFormats, videoCodecFamily, type YtdlpFormat } from '../src/extract/formatSelection.js';
import { classifyYtdlpError, summarizeYtdlpError } from '../src/extract/ytdlp.js';
import { enrichUnknownFormats, isProbeableCdnUrl } from '../src/extract/enrichFormats.js';

const f = (o: Partial<YtdlpFormat> & { format_id: string }): YtdlpFormat => ({ protocol: 'https', ext: 'mp4', ...o });

// Shaped after real yt-dlp output for a TikTok video (Nov 2026).
const tiktok: YtdlpFormat[] = [
  f({ format_id: 'audio', vcodec: 'none', acodec: 'mp3', ext: 'mp3' }),
  f({ format_id: 'download', vcodec: 'h264', acodec: 'aac', format_note: 'watermarked', preference: -2 }),
  f({ format_id: 'h264_540p_815015-0', vcodec: 'h264', acodec: 'aac', width: 576, height: 1024, tbr: 815 }),
  f({ format_id: 'h264_540p_1895168-0', vcodec: 'h264', acodec: 'aac', width: 576, height: 1024, tbr: 1895 }),
  f({ format_id: 'bytevc1_540p_668450-0', vcodec: 'h265', acodec: 'aac', width: 576, height: 1024, tbr: 668 }),
  f({ format_id: 'bytevc1_1080p_525968-0', vcodec: 'h265', acodec: 'aac', width: 1080, height: 1920, tbr: 526 }),
  f({ format_id: 'bytevc2_1080p_400000-0', vcodec: 'bytevc2', acodec: 'aac', width: 1080, height: 1920, tbr: 400, format_note: 'UNPLAYABLE', preference: -100 }),
];

describe('format selection', () => {
  it('TikTok: picks the highest resolution non-watermarked playable stream', () => {
    const s = selectFormats('tiktok', tiktok);
    expect(s.video.format_id).toBe('bytevc1_1080p_525968-0');
    expect(s.audio).toBeUndefined();
    expect(s.watermark).toBe('clean-source');
    expect(s.needsVideoTranscode).toBe(false);
  });

  it('TikTok: never uses the watermarked "download" stream when a clean one exists', () => {
    const s = selectFormats('tiktok', [
      f({ format_id: 'download', vcodec: 'h264', acodec: 'aac', width: 1080, height: 1920, format_note: 'Download video, watermarked' }),
      f({ format_id: 'h264_720p_1-0', vcodec: 'h264', acodec: 'aac', width: 720, height: 1280 }),
    ]);
    expect(s.video.format_id).toBe('h264_720p_1-0');
    expect(s.watermark).toBe('clean-source');
  });

  it('TikTok: falls back to a watermarked stream only when nothing else exists, and says so', () => {
    const s = selectFormats('tiktok', [f({ format_id: 'download', vcodec: 'h264', acodec: 'aac', format_note: 'watermarked' })]);
    expect(s.watermark).toBe('watermarked');
  });

  it('TikTok: never merges the separate music track onto the clip', () => {
    const s = selectFormats('tiktok', [
      f({ format_id: 'audio', vcodec: 'none', acodec: 'aac', ext: 'm4a' }),
      f({ format_id: 'bytevc1_1080p-0', vcodec: 'h265', acodec: 'none', width: 1080, height: 1920 }),
      f({ format_id: 'h264_720p-0', vcodec: 'h264', acodec: 'aac', width: 720, height: 1280 }),
    ]);
    // Prefers a stream carrying the clip's own audio over a silent one + unrelated music.
    expect(s.video.format_id).toBe('h264_720p-0');
    expect(s.audio).toBeUndefined();
  });

  it('same resolution: prefers H.264 unless HEVC carries more data', () => {
    const base = { acodec: 'aac', width: 1080, height: 1920 };
    expect(selectFormats('tiktok', [f({ format_id: 'h', vcodec: 'h264', tbr: 2000, ...base }), f({ format_id: 'x', vcodec: 'h265', tbr: 1500, ...base })]).video.format_id).toBe('h');
    expect(selectFormats('tiktok', [f({ format_id: 'h', vcodec: 'h264', tbr: 1000, ...base }), f({ format_id: 'x', vcodec: 'h265', tbr: 1500, ...base })]).video.format_id).toBe('x');
  });

  it('Instagram/Facebook: combines best DASH video with best audio', () => {
    const s = selectFormats('instagram', [
      f({ format_id: 'dash-1v', vcodec: 'avc1.640028', acodec: 'none', width: 720, height: 1280, tbr: 1500 }),
      f({ format_id: 'dash-2v', vcodec: 'avc1.4d401f', acodec: 'none', width: 480, height: 854, tbr: 800 }),
      f({ format_id: 'dash-a1', vcodec: 'none', acodec: 'mp4a.40.5', abr: 48 }),
      f({ format_id: 'dash-a2', vcodec: 'none', acodec: 'mp4a.40.2', abr: 128 }),
    ]);
    expect(s.formatSpec).toBe('dash-1v,dash-a2');
    expect(s.watermark).toBe('not-applicable');
    expect(s.needsAudioTranscode).toBe(false);
  });

  it('prefers an iPhone-native codec at equal resolution (avoids re-encoding)', () => {
    const s = selectFormats('facebook', [
      f({ format_id: 'vp9', vcodec: 'vp09.00.40.08', acodec: 'none', width: 1280, height: 720, tbr: 1650 }),
      f({ format_id: 'hd', vcodec: 'h264', acodec: 'aac', width: 1280, height: 720 }),
      f({ format_id: 'a', vcodec: 'none', acodec: 'mp4a.40.5', abr: 49 }),
    ]);
    expect(s.video.format_id).toBe('hd');
    expect(s.audio).toBeUndefined();
    expect(s.needsVideoTranscode).toBe(false);
  });

  it('never sacrifices resolution for codec: higher-res VP9 is chosen and flagged for conversion', () => {
    const s = selectFormats('facebook', [
      f({ format_id: 'vp9-1080', vcodec: 'vp09.00.40.08', acodec: 'none', width: 1080, height: 1080 }),
      f({ format_id: 'sd', vcodec: 'h264', acodec: 'aac', width: 400, height: 400 }),
      f({ format_id: 'a', vcodec: 'none', acodec: 'mp4a.40.29' }),
    ]);
    expect(s.video.format_id).toBe('vp9-1080');
    expect(s.needsVideoTranscode).toBe(true);
  });

  it('prefers higher frame rate at equal resolution', () => {
    const s = selectFormats('facebook', [
      f({ format_id: 'p30', vcodec: 'h264', acodec: 'aac', width: 1280, height: 720, fps: 30, tbr: 3000 }),
      f({ format_id: 'p60', vcodec: 'h264', acodec: 'aac', width: 1280, height: 720, fps: 59.94, tbr: 2000 }),
    ]);
    expect(s.video.format_id).toBe('p60');
  });

  it('flags Opus audio for AAC conversion', () => {
    const s = selectFormats('facebook', [
      f({ format_id: 'v', vcodec: 'avc1', acodec: 'none', width: 1280, height: 720 }),
      f({ format_id: 'a', vcodec: 'none', acodec: 'opus', abr: 160 }),
    ]);
    expect(s.needsAudioTranscode).toBe(true);
  });

  it('prefers streams with audio when no separate audio stream exists (Instagram from data-centre IPs)', () => {
    const s = selectFormats('instagram', [
      f({ format_id: '1', vcodec: 'h264', acodec: 'aac', width: 720, height: 1280, vbr: 1792 }),
      f({ format_id: 'dash-v', vcodec: 'avc1.4d401f', acodec: 'none', width: 720, height: 1280, tbr: 1796 }),
    ]);
    expect(s.video.format_id).toBe('1');
    expect(s.audio).toBeUndefined();
    expect(s.audioCodec).toBe('aac');
  });

  // Shaped after real yt-dlp output for an Instagram reel (Nov 2026); IDs are synthetic.
  const igLocal = [
    f({ format_id: 'dash-1000000000000001a', vcodec: 'none', acodec: 'mp4a.40.5', abr: 71, ext: 'm4a' }),
    // Progressive streams after enrichment probing (they carry the clip's own audio).
    f({ format_id: '1', vcodec: 'h264', acodec: 'aac', width: 720, height: 1280, vbr: 1100 }),
    f({ format_id: '2', vcodec: 'h264', acodec: 'aac', width: 540, height: 960, vbr: 700 }),
    f({ format_id: 'dash-1000000000000002v', vcodec: 'vp09.00.31.08', acodec: 'none', width: 720, height: 1280, tbr: 311 }),
    f({ format_id: 'dash-1000000000000003v', vcodec: 'vp09.00.31.08', acodec: 'none', width: 720, height: 1280, tbr: 536 }),
  ];
  // What Instagram returned to a cloud-hosted server for the same reel: has_audio=false everywhere, no DASH audio.
  const igMuted = [
    f({ format_id: '0', vcodec: 'h264', acodec: 'none', width: 720, height: 1280 }),
    f({ format_id: '1', vcodec: 'h264', acodec: 'none', width: 720, height: 1280 }),
    f({ format_id: 'dash-1000000000000003v', vcodec: 'vp09.00.31.08', acodec: 'none', width: 720, height: 1280, tbr: 536 }),
  ];

  it('Instagram: a stream with embedded audio is kept as is (no merge, no duplicate audio)', () => {
    const s = selectFormats('instagram', igLocal);
    expect(s.video.format_id).toBe('1');
    expect(s.audio).toBeUndefined();
    expect(s.formatSpec).toBe('1');
    expect(s).toMatchObject({ audioExpected: true, audioOffered: true, needsVideoTranscode: false });
  });

  it('Instagram: highest-resolution video-only stream is merged with its separate audio, with a complete fallback', () => {
    const s = selectFormats('instagram', [
      f({ format_id: 'dash-1080v', vcodec: 'avc1.640028', acodec: 'none', width: 1080, height: 1920, tbr: 2500 }),
      f({ format_id: '1', vcodec: 'h264', acodec: 'aac', width: 720, height: 1280, vbr: 1100 }),
      f({ format_id: 'dash-a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 128 }),
    ]);
    expect(s.formatSpec).toBe('dash-1080v,dash-a'); // resolution is not sacrificed for a muxed stream
    expect(s.fallback?.format_id).toBe('1'); // used only if the separate audio cannot be retrieved
    expect(s.audioExpected).toBe(true);
  });

  it('Instagram: a 1080p VP9-only video with separate audio is merged and flagged for the existing conversion', () => {
    const s = selectFormats('instagram', [
      f({ format_id: 'dash-1080v', vcodec: 'vp09.00.40.08', acodec: 'none', width: 1080, height: 1920, tbr: 1900 }),
      f({ format_id: 'dash-720v', vcodec: 'avc1.4d401f', acodec: 'none', width: 720, height: 1280, tbr: 1200 }),
      f({ format_id: 'dash-a', vcodec: 'none', acodec: 'mp4a.40.5', abr: 70 }),
    ]);
    expect(s.formatSpec).toBe('dash-1080v,dash-a');
    expect(s.needsVideoTranscode).toBe(true);
    expect(s.needsAudioTranscode).toBe(false);
    expect(s.fallback).toBeUndefined();
  });

  it('Instagram: when the platform offers no audio at all, nothing is invented', () => {
    const s = selectFormats('instagram', igMuted);
    expect(s.video.width).toBe(720);
    expect(s.audio).toBeUndefined();
    expect(s).toMatchObject({ audioExpected: false, audioOffered: false });
  });

  it('Instagram: streams with unknown audio metadata are not mistaken for silent ones nor double-mapped', () => {
    const s = selectFormats('instagram', [
      f({ format_id: '1', width: 720, height: 1280 }), // unlabeled progressive (probe failed): audio unknown
      f({ format_id: 'dash-a', vcodec: 'none', acodec: 'mp4a.40.5', abr: 70 }),
    ]);
    // The separate audio is merged; ffmpeg maps only that audio track, so any embedded audio is not duplicated.
    expect(s.formatSpec).toBe('1,dash-a');
    expect(s.audioExpected).toBe(true);
  });

  it('TikTok and Facebook selections are unchanged and never get an Instagram fallback', () => {
    expect(selectFormats('tiktok', tiktok)).toMatchObject({ formatSpec: 'bytevc1_1080p_525968-0', watermark: 'clean-source', fallback: undefined });
    const fb = selectFormats('facebook', [
      f({ format_id: 'dash-v', vcodec: 'avc1.640028', acodec: 'none', width: 1080, height: 1920, tbr: 2500 }),
      f({ format_id: 'sd', vcodec: 'h264', acodec: 'aac', width: 720, height: 1280 }),
      f({ format_id: 'dash-a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 128 }),
    ]);
    expect(fb).toMatchObject({ formatSpec: 'dash-v,dash-a', fallback: undefined });
  });

  it('ignores storyboards and unsupported protocols', () => {
    const s = selectFormats('facebook', [
      f({ format_id: 'sb', ext: 'mhtml', protocol: 'mhtml', vcodec: 'none', width: 4000, height: 4000 }),
      f({ format_id: 'rtmp', protocol: 'rtmp', vcodec: 'h264', width: 3840, height: 2160 }),
      f({ format_id: 'ok', vcodec: 'h264', acodec: 'aac', width: 640, height: 360 }),
    ]);
    expect(s.video.format_id).toBe('ok');
  });

  it('reports size estimates and throws when there is no video', () => {
    const s = selectFormats('instagram', [
      f({ format_id: 'v', vcodec: 'avc1', acodec: 'none', width: 720, height: 1280, filesize: 1000 }),
      f({ format_id: 'a', vcodec: 'none', acodec: 'mp4a.40.2', filesize: 200 }),
    ]);
    expect(s.estimatedBytes).toBe(1200);
    expect(() => selectFormats('instagram', [f({ format_id: 'a', vcodec: 'none', acodec: 'aac' })])).toThrowError(AppError);
    expect(() => selectFormats('tiktok', [])).toThrowError(/No downloadable video/);
  });

  it('codec family helpers', () => {
    expect(videoCodecFamily('avc1.64001F')).toBe('h264');
    expect(videoCodecFamily('hvc1.1.6.L120.90')).toBe('hevc');
    expect(videoCodecFamily('bytevc1')).toBe('hevc');
    expect(videoCodecFamily('av01.0.08M.08')).toBe('av1');
    expect(videoCodecFamily('vp09.00.40.08')).toBe('vp9');
    expect(videoCodecFamily('bytevc2')).toBe('unplayable');
    expect(audioCodecFamily('none')).toBeNull();
    expect(audioCodecFamily('mp4a.40.2')).toBe('aac');
    expect(audioCodecFamily('opus')).toBe('opus');
  });
});

describe('format enrichment (remote probing of unlabeled streams)', () => {
  it('only probes https URLs on the platform CDN allow-list', () => {
    expect(isProbeableCdnUrl('facebook', 'https://video.fcnx4-1.fna.fbcdn.net/o1/v/t2/x.mp4?a=b')).toBe(true);
    expect(isProbeableCdnUrl('facebook', 'http://video.fna.fbcdn.net/x.mp4')).toBe(false);
    expect(isProbeableCdnUrl('facebook', 'https://fbcdn.net.evil.com/x.mp4')).toBe(false);
    expect(isProbeableCdnUrl('facebook', 'https://evilfbcdn.net/x.mp4')).toBe(false);
    expect(isProbeableCdnUrl('facebook', 'https://169.254.169.254/x')).toBe(false);
    expect(isProbeableCdnUrl('facebook', 'file:///etc/passwd')).toBe(false);
    expect(isProbeableCdnUrl('tiktok', 'https://v16m.tiktokcdn.com/x.mp4')).toBe(false);
  });

  it('fills missing codec/resolution so an H.264 stream can beat VP9', async () => {
    const formats = [
      f({ format_id: 'vp9', vcodec: 'vp09.00.31.08', acodec: 'none', width: 720, height: 1280 }),
      f({ format_id: 'hd', url: 'https://video.xx.fbcdn.net/hd.mp4' }),
      f({ format_id: 'a', vcodec: 'none', acodec: 'mp4a.40.5' }),
    ];
    const prober = { probeRemote: async () => ({ videoCodec: 'h264', audioCodec: 'aac', width: 720, height: 1280, fps: 30 }) };
    await enrichUnknownFormats('facebook', formats, prober, { resolver: async () => ['157.240.1.35'] });
    expect(selectFormats('facebook', formats).video.format_id).toBe('hd');
  });

  it('does not probe when the CDN host resolves to a private address', async () => {
    const formats = [f({ format_id: 'hd', url: 'https://video.xx.fbcdn.net/hd.mp4' })];
    let called = false;
    const prober = { probeRemote: async () => ((called = true), null) };
    await enrichUnknownFormats('facebook', formats, prober, { resolver: async () => ['10.0.0.1'] });
    expect(called).toBe(false);
  });
});

describe('error classification', () => {
  it('keeps a sanitised extractor detail for server logs only', () => {
    const e = classifyYtdlpError("WARNING: [Instagram] The provided Instagram account cookies are no longer valid\nERROR: [Instagram] DzYxWvUtSrQ: This content isn't available to everyone: It can't be seen by certain audiences.");
    expect(e.code).toBe('AGE_RESTRICTED');
    expect(e.detail).toBe("ERROR: [Instagram] DzYxWvUtSrQ: This content isn't available to everyone: It can't be seen by certain audiences. [session cookies rejected]");
    expect(e.message).not.toMatch(/ERROR|cookies/i);
  });

  it('never keeps signed media URLs or long tokens in the detail', () => {
    const d = summarizeYtdlpError(
      'ERROR: unable to download video data: HTTP Error 403: Forbidden (https://instagram.fxyz1-1.fna.fbcdn.net/o1/v/t2/f2/m86/AQN.mp4?_nc_ht=x&oh=00_AfSecretSignature&oe=6789) token=' + 'A'.repeat(80),
    )!;
    expect(d).toContain('instagram.fxyz1-1.fna.fbcdn.net/o1/v/t2/f2/m86/AQN.mp4');
    expect(d).not.toMatch(/oh=|oe=|_nc_ht|AfSecretSignature/);
    expect(d).toContain('[token]');
    expect(summarizeYtdlpError('')).toBeUndefined();
  });

  it.each([
    ['ERROR: [TikTok] 123: Your IP address is blocked from accessing this post', 'PLATFORM_BLOCKED'],
    ['ERROR: [Instagram] abc: Requested content is not available, rate-limit reached or login required', 'PLATFORM_BLOCKED'],
    ['ERROR: [TikTok] 1: Unable to download webpage: HTTP Error 403: Forbidden', 'PLATFORM_BLOCKED'],
    ['ERROR: [TikTok] 1: You do not have permission to view this post. Log into an account that has access', 'PRIVATE_OR_LOGIN_REQUIRED'],
    ['ERROR: [facebook] 1: This video is only available for registered users. Use --cookies', 'PRIVATE_OR_LOGIN_REQUIRED'],
    ['ERROR: No suitable extractor found for URL https://www.tiktok.com/?_r=1', 'UNSUPPORTED_URL'],
    ["ERROR: [Instagram] abc: There's no video in this post", 'NO_VIDEO'],
    ['ERROR: [TikTok] 1: Video not available, status code 10204', 'UNAVAILABLE'],
    ['ERROR: [download] File is larger than max-filesize (12345 bytes > 100 bytes). Aborting.', 'TOO_LARGE'],
    ['ERROR: something completely new', 'EXTRACTION_FAILED'],
    // Real yt-dlp 2026.11.23 output for instagram.com/reel/DzYxWvUtSrQ (Instagram age gate for logged-out viewers).
    ["ERROR: [Instagram] DzYxWvUtSrQ: This content isn't available to everyone: It can't be seen by certain audiences.", 'AGE_RESTRICTED'],
    ['ERROR: [Instagram] x: This content isn’t available to everyone: It can’t be seen by certain audiences.', 'AGE_RESTRICTED'],
    ['ERROR: [Instagram] x: Restricted Video: You must be 18 years old or over to see this video. Use --cookies', 'AGE_RESTRICTED'],
    ['ERROR: [Instagram] x: Instagram sent an empty media response. Check if this post is accessible in your browser without being logged-in. If it is not, then use --cookies-from-browser or --cookies for the authentication.', 'PRIVATE_OR_LOGIN_REQUIRED'],
    ['ERROR: [Instagram] x: This content is only available for registered users who follow this account. Use --cookies', 'PRIVATE_OR_LOGIN_REQUIRED'],
  ])('%s -> %s', (stderr, expected) => {
    const e = classifyYtdlpError(stderr);
    expect(e.code).toBe(expected);
    // Raw stderr must never be forwarded to clients.
    expect(e.message).not.toContain('ERROR:');
  });
});
