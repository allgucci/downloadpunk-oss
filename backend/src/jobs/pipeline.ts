import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from '../errors.js';
import { enrichUnknownFormats } from '../extract/enrichFormats.js';
import { audioCodecFamily, selectFormats, videoCodecFamily, type YtdlpFormat } from '../extract/formatSelection.js';
import type { ProbeResult, YtDlp } from '../extract/ytdlp.js';
import type { Ffmpeg } from '../media/ffmpeg.js';
import type { CpuUsage } from '../util/cpuSampler.js';
import { NoRedirectError, resolveShortUrl } from '../net/resolveShortUrl.js';
import type { ParsedVideoUrl } from '../platforms/detect.js';
import type { AudioStatus, JobPipeline, JobResult } from './jobManager.js';

export interface PipelineDeps {
  ytdlp: Pick<YtDlp, 'probe' | 'download'>;
  /** finalize may resolve to CPU usage (Linux) or nothing. */
  ffmpeg: Pick<Ffmpeg, 'probe' | 'probeRemote'> & { finalize(...args: Parameters<Ffmpeg['finalize']>): Promise<CpuUsage | undefined | void> };
  maxFileSizeBytes: number;
  resolve?: typeof resolveShortUrl;
  log?: (message: string) => void;
  /**
   * Optional cookie file for the owner's own Instagram account. Used only as a fallback for PUBLIC Instagram
   * videos that Instagram age-gates, or serves without any audio, to logged-out viewers. Never for the first
   * attempt, never for other platforms, and never for private posts.
   */
  instagramCookiesFile?: string;
  /** Longest X video accepted, in seconds (default 300). Other platforms have no duration limit. */
  maxVideoDurationSec?: number;
}

type Stage = 'resolve' | 'extract' | 'duration' | 'select' | 'download' | 'finalize' | 'validate';

/** Platforms whose videos must be no longer than `maxVideoDurationSec`. */
const DURATION_LIMITED = new Set(['x']);
/** ffprobe's measurement of a finished file may exceed the platform's rounded duration slightly. */
const FINAL_DURATION_TOLERANCE_SEC = 1.5;

/** 75 -> "1:15", 3754 -> "1:02:34". */
export function formatClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

function limitText(limitSec: number): string {
  if (limitSec % 60 !== 0) return formatClock(limitSec);
  const minutes = limitSec / 60;
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

export function videoTooLong(durationSec: number, limitSec: number): AppError {
  // Never display an over-limit length as equal to the limit (e.g. 300.4 s must not read "5:00").
  const shown = formatClock(Math.max(Math.ceil(durationSec), Math.floor(limitSec) + 1));
  return new AppError(
    'VIDEO_TOO_LONG',
    `DownloadPunk currently supports videos up to ${limitText(limitSec)} long. Video length: ${shown}. Maximum supported length: ${formatClock(limitSec)}.`,
  );
}

function positive(n: unknown): number | undefined {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined;
}

/** One structured log line per job: enough to diagnose a failure without secrets or signed media URLs. */
interface Diagnostics {
  platform: string;
  id?: string;
  extractor: 'yt-dlp';
  session: 'logged-out' | 'instagram-session';
  stage: Stage;
  metadata: boolean;
  formats?: { video: number; audioOnly: number; withAudio: number };
  selected?: string;
  fallback?: { reason: 'age-restricted' | 'no-audio'; result: string };
  /** Instagram separate-audio download failure handling (commit 182eab1). */
  audioDownload?: 'complete-stream' | 'video-only';
  audioStatus?: AudioStatus;
  /** X: duration from the metadata (or the stream) and the limit it was checked against. */
  durationSec?: number;
  maxDurationSec?: number;
  /** yt-dlp warnings from the metadata request (URLs removed). */
  warnings?: string[];
  outcome?: 'ready' | 'failed';
  error?: string;
  detail?: string;
  durationMs?: number;
  /** Milliseconds per stage: resolve, metadata, enrich, select, download (video/audio), probe, merge or encode, verify. */
  t?: Record<string, number>;
  /** Source and output codecs as video+audio, e.g. "av1+aac>h264+aac". */
  codecs?: string;
  /** Why conversion was needed (only when it was). */
  reencode?: string;
  /** Media received from the platform and size of the prepared file. */
  bytes?: { source?: number; output?: number };
  /** FFmpeg CPU usage while finalizing (Linux only): CPU seconds, average cores in use and peak threads. */
  ffmpegCpu?: { sec: number; cores: number; threads: number };
}

function countFormats(formats: readonly YtdlpFormat[]): NonNullable<Diagnostics['formats']> {
  const isVideo = (f: YtdlpFormat) => f.vcodec !== 'none';
  const isAudio = (f: YtdlpFormat) => Boolean(f.acodec) && f.acodec !== 'none';
  return {
    video: formats.filter(isVideo).length,
    audioOnly: formats.filter((f) => !isVideo(f) && isAudio(f)).length,
    withAudio: formats.filter((f) => isVideo(f) && isAudio(f)).length,
  };
}

const INSTAGRAM_AGE_MESSAGE =
  'Instagram has marked this video as age-restricted, so it only shows it to signed-in adult accounts. DownloadPunk downloads as a logged-out viewer and cannot access it.';
const INSTAGRAM_AGE_SESSION_FAILED_MESSAGE =
  'Instagram has marked this video as age-restricted. The Instagram sign-in configured for DownloadPunk could not open it either: the session may have expired, or the account may not be verified as an adult.';

/** Diagnostic suffix when Instagram refused the configured session (expired / logged out / challenged). */
function sessionOutcome(err: unknown): string {
  const code = err instanceof AppError ? err.code : 'INTERNAL';
  const detail = err instanceof AppError ? (err.detail ?? '') : '';
  return `failed:${code}${/cookies rejected|HTTP Error 401/i.test(detail) ? ':session-rejected' : ''}`;
}

const NATIVE_VIDEO = new Set(['h264', 'hevc']);
const NATIVE_AUDIO = new Set(['aac', 'mp3', 'ac3', 'eac3', 'alac']);

/**
 * Why a conversion was unavoidable, for the diagnostics line: the source codec and the best iPhone-compatible
 * (H.264/HEVC) stream the platform offered, which is lower resolution (or absent) whenever video is re-encoded.
 */
export function reencodeReason(
  src: { videoCodec: string; width: number; height: number },
  audioCodec: string | undefined,
  video: boolean,
  audio: boolean,
  formats: readonly YtdlpFormat[],
): string {
  const parts: string[] = [];
  if (video) {
    let best: YtdlpFormat | undefined;
    for (const f of formats) {
      const fam = videoCodecFamily(f.vcodec);
      if ((fam === 'h264' || fam === 'hevc') && (f.width ?? 0) * (f.height ?? 0) > (best?.width ?? 0) * (best?.height ?? 0)) best = f;
    }
    const offered = best?.width && best.height ? `${best.width}x${best.height}` : 'none';
    parts.push(`video ${src.videoCodec} ${src.width}x${src.height} not iPhone-compatible (best h264/hevc offered: ${offered})`);
  }
  if (audio) parts.push(`audio ${audioCodec} not iPhone-compatible`);
  return parts.join('; ');
}

function safeNamePart(s: string | undefined): string {
  return (s ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
}

/** Download failures after which the Instagram audio fallback may still produce a usable file. */
function isRecoverableDownloadError(err: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return false;
  return err instanceof AppError && err.code !== 'TIMEOUT' && err.code !== 'TOO_LARGE';
}

export function createPipeline(deps: PipelineDeps): JobPipeline {
  const resolve = deps.resolve ?? resolveShortUrl;

  const run = async (ctx: Parameters<JobPipeline>[0], diag: Diagnostics): Promise<JobResult> => {
    const { signal } = ctx;
    let parsed: ParsedVideoUrl = ctx.parsed;
    const t: Record<string, number> = (diag.t = {});
    const timed = async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
      const start = performance.now();
      try {
        return await fn();
      } finally {
        t[key] = (t[key] ?? 0) + Math.round(performance.now() - start);
      }
    };

    // 1. Expand share/short links with validated, allow-listed redirects.
    if (parsed.isShort) {
      diag.stage = 'resolve';
      ctx.update('resolving');
      try {
        parsed = await timed('resolve', () => resolve(parsed, { signal }));
        deps.log?.(`[job ${ctx.id}] ${parsed.platform} share link resolved to ${parsed.dedupeKey}`);
      } catch (err) {
        if (err instanceof AppError) deps.log?.(`[job ${ctx.id}] ${parsed.platform} share link resolution: ${err.code}`);
        // If the platform answered without an HTTP redirect (e.g. a JS redirect page), let yt-dlp's own
        // platform-specific short-link extractor handle it. Security rejections are never bypassed.
        if (!(err instanceof NoRedirectError) || signal.aborted) throw err;
      }
    }

    // 2. Extract metadata and the format list.
    diag.stage = 'extract';
    diag.id = parsed.id;
    ctx.update('extracting');
    const sessionProbe = () =>
      deps.ytdlp.probe(parsed.platform, parsed.url, ctx.dir, signal, { cookiesFile: deps.instagramCookiesFile, infoName: 'info-session.json' });
    let probed: ProbeResult;
    const metadataStart = performance.now();
    try {
      probed = await deps.ytdlp.probe(parsed.platform, parsed.url, ctx.dir, signal);
    } catch (err) {
      // The link already passed DownloadPunk's validation, so "unsupported URL" from yt-dlp is not the user's fault:
      // either a share link could not be expanded, or the extractor could not handle the canonical URL.
      if (err instanceof AppError && err.code === 'UNSUPPORTED_URL') {
        deps.log?.(`[job ${ctx.id}] ${parsed.platform} extractor rejected ${parsed.isShort ? 'unresolved share link' : 'canonical URL'}`);
        throw parsed.isShort
          ? new AppError('RESOLVE_FAILED', 'The share link could not be expanded to a video link. It may have expired or the platform may be limiting requests.', { cause: err, detail: err.detail })
          : new AppError('EXTRACTION_FAILED', 'The video link is valid, but the extractor could not read it. The platform may have changed; try again later.', { cause: err, detail: err.detail });
      }
      // Instagram age gate on a public post: the only permitted route is the owner's own signed-in account.
      if (!(parsed.platform === 'instagram' && err instanceof AppError && err.code === 'AGE_RESTRICTED')) throw err;
      if (!deps.instagramCookiesFile) {
        diag.fallback = { reason: 'age-restricted', result: 'not-configured' };
        throw new AppError('AGE_RESTRICTED', INSTAGRAM_AGE_MESSAGE, { cause: err, detail: err.detail });
      }
      try {
        probed = await sessionProbe();
        if (probed.cookiesRejected) throw new AppError('AGE_RESTRICTED', INSTAGRAM_AGE_SESSION_FAILED_MESSAGE, { detail: 'session cookies rejected' });
        diag.session = 'instagram-session';
        diag.fallback = { reason: 'age-restricted', result: 'ok' };
      } catch (fbErr) {
        const code = fbErr instanceof AppError ? fbErr.code : 'INTERNAL';
        const detail = fbErr instanceof AppError ? fbErr.detail : undefined;
        diag.fallback = { reason: 'age-restricted', result: sessionOutcome(fbErr) };
        if (signal.aborted || code === 'TIMEOUT') throw fbErr;
        throw new AppError('AGE_RESTRICTED', INSTAGRAM_AGE_SESSION_FAILED_MESSAGE, { cause: fbErr, detail: detail ?? err.detail });
      }
    }
    t.metadata = Math.round(performance.now() - metadataStart);
    let { info, infoPath } = probed;
    const leftovers: string[] = []; // info files of probes whose result was not used
    diag.metadata = true;
    if (probed.warnings?.length) diag.warnings = probed.warnings;

    // 3. Choose the best stream(s). Formats without codec/resolution metadata are inspected first (stream headers
    //    only; for X this also reveals the length of GIFs, whose metadata often has none).
    let formats = await timed('enrich', () => enrichUnknownFormats(parsed.platform, info.formats ?? [], deps.ffmpeg, { signal }));

    // X: live streams and over-length videos are rejected from the metadata alone, before any media is
    // downloaded or processed. Nothing is trimmed: a longer video is refused, never cut to the limit.
    if (DURATION_LIMITED.has(parsed.platform)) {
      diag.stage = 'duration';
      const live = typeof info.live_status === 'string' ? info.live_status : undefined;
      if (info.is_live === true || live === 'is_live' || live === 'is_upcoming' || live === 'post_live') {
        throw new AppError(
          'LIVE_UNSUPPORTED',
          live === 'is_upcoming'
            ? 'This is an upcoming live stream or premiere. Only recorded videos are supported.'
            : live === 'post_live'
              ? 'This live stream has just ended and its recording is still being processed. Try again later.'
              : 'Live streams are not supported. Paste a link to a recorded video.',
        );
      }
      const limit = deps.maxVideoDurationSec ?? 300;
      const duration =
        positive(info.duration) ?? Math.max(0, ...formats.map((f) => positive((f as YtdlpFormat & { duration?: number }).duration) ?? 0));
      diag.maxDurationSec = limit;
      if (!duration) {
        throw new AppError(
          'DURATION_UNKNOWN',
          `DownloadPunk could not find out how long this video is, so it was not downloaded. Videos from X can be up to ${limitText(limit)} long.`,
        );
      }
      diag.durationSec = Math.round(duration * 10) / 10;
      if (duration > limit) throw videoTooLong(duration, limit);
    }

    diag.stage = 'select';
    const selectStart = performance.now();
    let selection = selectFormats(parsed.platform, formats);
    diag.formats = countFormats(formats);

    // Instagram offered no audio at all to the logged-out request (e.g. licensed music muted for the server):
    // if the owner configured their own session, ask once more as that account and use it only if it has audio.
    if (parsed.platform === 'instagram' && !selection.audioOffered && diag.session === 'logged-out') {
      if (!deps.instagramCookiesFile) {
        diag.fallback = { reason: 'no-audio', result: 'not-configured' };
      } else {
        try {
          const alt = await sessionProbe();
          const altFormats = await enrichUnknownFormats('instagram', alt.info.formats ?? [], deps.ffmpeg, { signal });
          const altSelection = selectFormats('instagram', altFormats);
          if (altSelection.audioOffered && !alt.cookiesRejected) {
            leftovers.push(infoPath);
            ({ info, infoPath } = alt);
            formats = altFormats;
            selection = altSelection;
            diag.session = 'instagram-session';
            diag.formats = countFormats(formats);
            diag.fallback = { reason: 'no-audio', result: 'ok' };
          } else {
            leftovers.push(alt.infoPath);
            diag.fallback = { reason: 'no-audio', result: alt.cookiesRejected ? 'session-rejected' : 'no-audio-either' };
          }
        } catch (fbErr) {
          if (signal.aborted) throw fbErr;
          diag.fallback = { reason: 'no-audio', result: sessionOutcome(fbErr) };
        }
      }
    }
    diag.selected = selection.formatSpec;
    t.select = Math.round(performance.now() - selectStart);

    const title = (info.title ?? info.fulltitle ?? '').toString().slice(0, 300) || undefined;
    const uploader = (info.uploader ?? info.channel ?? '').toString().slice(0, 120) || undefined;
    const thumbnail = typeof info.thumbnail === 'string' && info.thumbnail.startsWith('https://') ? info.thumbnail : undefined;
    ctx.setMeta({ title, thumbnail });
    deps.log?.(
      `[job ${ctx.id}] ${parsed.platform} formats: ${formats
        .map((f) => `${f.format_id}:${f.vcodec ?? '?'}/${f.acodec ?? '?'}:${f.width ?? '?'}x${f.height ?? '?'}`)
        .join(' ')} -> ${selection.formatSpec}`,
    );
    if (!selection.estimatedBytes && typeof info.duration === 'number') {
      // Estimate from bitrate (kbit/s) x duration when the platform does not report sizes.
      const kbps = (selection.video.tbr ?? 0) + (selection.audio?.tbr ?? selection.audio?.abr ?? 0);
      if (kbps > 0) selection.estimatedBytes = Math.round((kbps * 1000 * info.duration) / 8);
    }
    // Estimates are approximate: allow 10% slack before refusing; yt-dlp enforces the exact limit while downloading.
    if (selection.estimatedBytes && selection.estimatedBytes > deps.maxFileSizeBytes * 1.1) {
      throw new AppError('TOO_LARGE', 'That video is larger than the configured size limit.');
    }

    // 4. Download (separate files when video and audio are separate streams).
    diag.stage = 'download';
    ctx.update('downloading', { percent: 0 });
    // Media payload received from the platform, measured from the stream files on disk (every attempt counts).
    let sourceBytes = 0;
    const fetchStreams = async (formatSpec: string, expected: number) => {
      const got = await fetchRaw(formatSpec, expected);
      for (const f of got.values()) sourceBytes += (await fs.stat(f).catch(() => ({ size: 0 }))).size;
      return got;
    };
    // Per-format transfer time, from yt-dlp's first to last progress report for that stream (excludes start-up).
    const streamMs = new Map<string, { first: number; last: number }>();
    const fetchRaw = (formatSpec: string, expected: number) => {
      const perFormat = new Map<string, { done: number; total?: number }>();
      return deps.ytdlp.download(
        infoPath,
        formatSpec,
        ctx.dir,
        deps.maxFileSizeBytes,
        (p) => {
          perFormat.set(p.formatId ?? '?', { done: p.downloadedBytes, total: p.totalBytes });
          const now = performance.now();
          const span = streamMs.get(p.formatId ?? '?');
          if (span) span.last = now;
          else streamMs.set(p.formatId ?? '?', { first: now, last: now });
          let done = 0;
          let total = 0;
          let allKnown = true;
          for (const v of perFormat.values()) {
            done += v.done;
            if (v.total) total += v.total;
            else allKnown = false;
          }
          if (done > deps.maxFileSizeBytes) return; // yt-dlp enforces the limit; just stop reporting.
          const percent = allKnown && total > 0 && perFormat.size >= expected ? Math.min(99, Math.floor((done / total) * 100)) : undefined;
          ctx.update('downloading', { percent, downloadedBytes: done, totalBytes: allKnown && total > 0 ? total : undefined });
        },
        signal,
      );
    };

    let videoFormat = selection.video;
    let audioFormat = selection.audio;
    let audioFallback = false;
    let audioRetrievalFailed = false;
    let files: Map<string, string>;
    const downloadStart = performance.now();
    try {
      files = await fetchStreams(selection.formatSpec, audioFormat ? 2 : 1);
    } catch (err) {
      // Instagram only: a failed separate-audio download must not cost the whole video (handled below).
      if (!(parsed.platform === 'instagram' && audioFormat && isRecoverableDownloadError(err, signal))) throw err;
      deps.log?.(`[job ${ctx.id}] instagram stream download failed (${err instanceof AppError ? err.code : 'error'})`);
      files = new Map();
    }

    if (parsed.platform === 'instagram' && audioFormat && !files.get(audioFormat.format_id)) {
      const missingAudio = audioFormat.format_id;
      audioFormat = undefined;
      if (selection.fallback) {
        // Lower resolution with the clip's own sound beats a silent higher resolution.
        deps.log?.(`[job ${ctx.id}] instagram audio ${missingAudio} not retrieved; using complete stream ${selection.fallback.format_id}`);
        await Promise.all([...files.values()].map((f) => fs.rm(f, { force: true }).catch(() => undefined)));
        videoFormat = selection.fallback;
        audioFallback = true;
        diag.audioDownload = 'complete-stream';
        files = await fetchStreams(videoFormat.format_id, 1);
      } else {
        deps.log?.(`[job ${ctx.id}] instagram audio ${missingAudio} not retrieved and no complete stream exists; video only`);
        audioRetrievalFailed = true;
        diag.audioDownload = 'video-only';
        if (!files.get(videoFormat.format_id)) files = await fetchStreams(videoFormat.format_id, 1);
      }
    }

    t.download = Math.round(performance.now() - downloadStart);
    const spanMs = (id: string | undefined) => {
      const sp = id ? streamMs.get(id) : undefined;
      return sp ? Math.round(sp.last - sp.first) : undefined;
    };
    const videoMs = spanMs(videoFormat.format_id);
    const audioMs = spanMs(audioFormat?.format_id);
    if (videoMs !== undefined) t.videoDownload = videoMs;
    if (audioMs !== undefined) t.audioDownload = audioMs;
    const videoFile = files.get(videoFormat.format_id) ?? (files.size === 1 ? [...files.values()][0] : undefined);
    const audioFile = audioFormat ? files.get(audioFormat.format_id) : undefined;
    if (!videoFile) throw new AppError('PROCESSING_FAILED', 'The video stream was not downloaded.');
    if (audioFormat && !audioFile) throw new AppError('PROCESSING_FAILED', 'The audio stream was not downloaded.');

    // 5. Inspect the real streams and build an iPhone-compatible MP4 (stream copy whenever possible).
    diag.stage = 'finalize';
    ctx.update('processing', { percent: 0 });
    const probeStart = performance.now();
    const src = await deps.ffmpeg.probe(videoFile, signal);
    const audioProbe = audioFile ? await deps.ffmpeg.probe(audioFile, signal).catch(() => undefined) : undefined;
    t.probe = Math.round(performance.now() - probeStart);
    const audioCodec = audioFile ? audioProbe?.audioCodec : src.audioCodec;
    const transcodeVideo = !NATIVE_VIDEO.has(src.videoCodec);
    const transcodeAudio = audioCodec !== undefined && !NATIVE_AUDIO.has(audioCodec);
    if (transcodeVideo || transcodeAudio) diag.reencode = reencodeReason(src, audioCodec, transcodeVideo, transcodeAudio, formats);

    const idPart = safeNamePart(parsed.id ?? info.id) || ctx.id.slice(0, 8);
    const fileName = `DownloadPunk_${parsed.platform}_${idPart}.mp4`;
    const output = path.join(ctx.dir, fileName);
    const finalizeStart = performance.now();
    const cpu = await deps.ffmpeg.finalize(
      { video: videoFile, audio: audioFile },
      output,
      { transcodeVideo, transcodeAudio, videoCodec: src.videoCodec, durationSec: src.durationSec ?? (typeof info.duration === 'number' ? info.duration : undefined) },
      signal,
      (fraction) => ctx.update('processing', { percent: Math.floor(fraction * 100) }),
    );
    const finalizeMs = Math.round(performance.now() - finalizeStart);
    t[transcodeVideo || transcodeAudio ? 'encode' : 'merge'] = finalizeMs;
    if (cpu && finalizeMs > 0) diag.ffmpegCpu = { sec: cpu.cpuSec, cores: Math.round((cpu.cpuSec / (finalizeMs / 1000)) * 10) / 10, threads: cpu.maxThreads };

    // Free disk space immediately: only the final file is kept.
    await Promise.all(
      [...files.values(), infoPath, ...leftovers].filter((f) => f !== output).map((f) => fs.rm(f, { force: true }).catch(() => undefined)),
    );

    // 6. Verify what we actually produced; these are the numbers shown to the user.
    diag.stage = 'validate';
    const verifyStart = performance.now();
    const out = await deps.ffmpeg.probe(output, signal);
    const stat = await fs.stat(output);
    t.verify = Math.round(performance.now() - verifyStart);
    const audioFamily = audioFormat ? audioCodecFamily(audioFormat.acodec) : null;
    const sourceAudio = audioCodec ?? (audioFamily && audioFamily !== 'unknown' ? audioFamily : (audioFormat?.acodec ?? undefined));
    diag.codecs = `${src.videoCodec}+${sourceAudio ?? 'none'}>${out.videoCodec}+${out.audioCodec ?? 'none'}`;
    diag.bytes = { ...(sourceBytes > 0 ? { source: sourceBytes } : {}), output: stat.size };
    if (stat.size > deps.maxFileSizeBytes) throw new AppError('TOO_LARGE', 'That video is larger than the configured size limit.');
    // Safeguard: the measured length of the finished file must also be within the X limit.
    if (DURATION_LIMITED.has(parsed.platform) && out.durationSec) {
      const limit = deps.maxVideoDurationSec ?? 300;
      if (out.durationSec > limit + FINAL_DURATION_TOLERANCE_SEC) throw videoTooLong(out.durationSec, limit);
    }

    // A missing soundtrack is never assumed to mean "the original is silent" unless the platform says so.
    const audioExpected = audioFallback || (selection.audioExpected && !audioRetrievalFailed);
    let audioStatus: AudioStatus;
    if (out.audioCodec) audioStatus = 'present';
    else if (audioCodec) audioStatus = 'merge-failed'; // the downloaded input had audio, the output does not
    else if (audioRetrievalFailed || audioExpected) audioStatus = 'retrieval-failed';
    else if (parsed.platform === 'instagram') audioStatus = 'unavailable';
    else audioStatus = 'none';
    diag.audioStatus = audioStatus;
    if (audioStatus !== 'present') deps.log?.(`[job ${ctx.id}] ${parsed.platform} audio status: ${audioStatus} (offered=${selection.audioOffered})`);

    const result: JobResult = {
      filePath: output,
      fileName,
      sizeBytes: stat.size,
      width: out.displayWidth,
      height: out.displayHeight,
      fps: out.fps,
      durationSec: out.durationSec,
      videoCodec: out.videoCodec,
      audioCodec: out.audioCodec,
      title,
      uploader,
      thumbnail,
      sourceUrl: parsed.url,
      watermark: selection.watermark,
      reencoded: { video: transcodeVideo, audio: transcodeAudio },
      sourceFormat: audioFormat ? `${videoFormat.format_id},${audioFormat.format_id}` : videoFormat.format_id,
      audioStatus,
      ...(audioFallback ? { audioFallback: true } : {}),
      ...(probed.item ? { item: probed.item } : {}),
      ...(sourceBytes > 0 ? { sourceBytes } : {}),
    };
    return result;
  };

  return async (ctx) => {
    const started = Date.now();
    const diag: Diagnostics = { platform: ctx.parsed.platform, id: ctx.parsed.id, extractor: 'yt-dlp', session: 'logged-out', stage: 'resolve', metadata: false };
    try {
      const result = await run(ctx, diag);
      diag.outcome = 'ready';
      return result;
    } catch (err) {
      diag.outcome = 'failed';
      diag.error = err instanceof AppError ? err.code : 'INTERNAL';
      const detail = err instanceof AppError ? err.detail : err instanceof Error ? err.message : undefined;
      if (detail) diag.detail = detail.slice(0, 300);
      throw err;
    } finally {
      diag.durationMs = Date.now() - started;
      deps.log?.(`[job ${ctx.id}] diag ${JSON.stringify(diag)}`);
    }
  };
}
