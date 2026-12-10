import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from '../errors.js';
import type { Platform } from '../platforms/detect.js';
import { envWithoutProxyVariables } from '../net/egress.js';
import { runProcess } from '../util/process.js';
import type { YtdlpFormat } from './formatSelection.js';

export interface VideoInfo {
  id?: string;
  title?: string;
  fulltitle?: string;
  description?: string;
  uploader?: string;
  channel?: string;
  duration?: number;
  thumbnail?: string;
  webpage_url?: string;
  extractor_key?: string;
  _type?: string;
  formats?: YtdlpFormat[];
  entries?: VideoInfo[];
  [key: string]: unknown;
}

export interface ProbeOptions {
  /**
   * Netscape cookie file for this probe only (the Instagram session fallback). A private copy is made inside the
   * job folder so concurrent jobs never write to the same file, and it is deleted as soon as the probe ends.
   */
  cookiesFile?: string;
  /** File name for the info JSON inside the job folder (lets a fallback probe keep the primary result). */
  infoName?: string;
}

export interface ProbeResult {
  info: VideoInfo;
  infoPath: string;
  /** yt-dlp reported that the supplied cookies were rejected and fell back to logged-out extraction. */
  cookiesRejected?: boolean;
  /** The post held several videos; `index` (1-based) is the one returned. */
  item?: { index: number; count: number };
  /** yt-dlp's WARNING lines (deduplicated, URLs removed, at most 5), kept for the job's diagnostic log line. */
  warnings?: string[];
}

/** WARNING lines from yt-dlp's stderr, safe for logs: signed URLs and query strings are removed. */
export function ytdlpWarnings(stderr: string): string[] {
  const out: string[] = [];
  for (const raw of stderr.split(/\r?\n/)) {
    if (!raw.startsWith('WARNING:')) continue;
    const line = raw
      .slice(8)
      .trim()
      .replace(/https?:\/\/\S+/g, '<url>')
      .slice(0, 200);
    if (line && !out.includes(line)) out.push(line);
    if (out.length >= 5) break;
  }
  return out;
}

export interface DownloadProgress {
  downloadedBytes: number;
  totalBytes?: number;
  formatId?: string;
}

/**
 * yt-dlp extractors allowed per platform. The generic extractor is never enabled, so a link can never make
 * yt-dlp fetch an arbitrary (e.g. internal) URL.
 */
const EXTRACTORS: Record<Platform, string> = {
  tiktok: 'TikTok,vm.tiktok',
  instagram: 'Instagram',
  facebook: 'facebook,facebook:reel,FacebookPluginsVideo,FacebookRedirectURL',
  // Single posts only (plus X's own t.co shortener). Spaces, broadcasts, cards and events are not enabled.
  x: 'twitter,twitter:shortener',
};

export interface YtdlpOptions {
  binary: string;
  ffmpegPath: string;
  cookiesFile?: string;
  timeoutMs: number;
  /**
   * Pinning CONNECT proxy (net/egress.ts) for all of yt-dlp's connections, including the FFmpeg downloads it
   * starts itself: every connection then goes to a validated public address. Proxy variables are removed from the
   * environment so they cannot bypass or replace it.
   */
  proxyUrl?: string;
}

/** Has a video track (yt-dlp leaves vcodec empty for some progressive streams, e.g. X MP4s and GIFs). */
const formatHasVideo = (f: YtdlpFormat) => f.vcodec !== 'none' && Boolean(f.vcodec || f.width || f.height);

const PROGRESS_PREFIX = 'DPPROG';
const FILE_PREFIX = 'DPFILE';

export class YtDlp {
  constructor(private readonly opts: YtdlpOptions) {}

  /** Child environment: without proxy variables when the pinning proxy is used. */
  processEnv(): NodeJS.ProcessEnv {
    return this.opts.proxyUrl ? envWithoutProxyVariables() : process.env;
  }

  /** Arguments shared by every yt-dlp call (exposed for tests). */
  commonArgs(): string[] {
    return this.baseArgs();
  }

  private baseArgs(cookiesOverride?: string): string[] {
    const args = [
      '--ignore-config',
      '--no-playlist',
      '--no-cache-dir',
      '--no-mtime',
      '--socket-timeout',
      '20',
      '--retries',
      '3',
      '--extractor-retries',
      '2',
    ];
    const cookies = cookiesOverride ?? this.opts.cookiesFile;
    if (cookies) args.push('--cookies', cookies);
    if (this.opts.proxyUrl) args.push('--proxy', this.opts.proxyUrl);
    return args;
  }

  async version(): Promise<string | null> {
    try {
      const r = await runProcess(this.opts.binary, ['--version'], { timeoutMs: 15_000 });
      return r.code === 0 ? r.stdout.trim() : null;
    } catch {
      return null;
    }
  }

  /** Extracts metadata + formats without downloading. Writes the chosen entry to `<dir>/info.json`. */
  async probe(platform: Platform, url: string, dir: string, signal?: AbortSignal, options: ProbeOptions = {}): Promise<ProbeResult> {
    let sessionCopy: string | undefined;
    if (options.cookiesFile) {
      sessionCopy = path.join(dir, `.session-${process.hrtime.bigint()}.txt`);
      await fs.copyFile(options.cookiesFile, sessionCopy);
      await fs.chmod(sessionCopy, 0o600).catch(() => undefined);
    }
    const args = [...this.baseArgs(sessionCopy), '--use-extractors', EXTRACTORS[platform], '--dump-single-json', '--skip-download', '--', url];
    let r: Awaited<ReturnType<typeof runProcess>>;
    try {
      r = await runProcess(this.opts.binary, args, {
        cwd: dir,
        timeoutMs: Math.min(this.opts.timeoutMs, 120_000),
        signal,
        maxStdoutBytes: 24 * 1024 * 1024,
        env: this.processEnv(),
      });
    } finally {
      if (sessionCopy) await fs.rm(sessionCopy, { force: true }).catch(() => undefined);
    }
    const cookiesRejected = /cookies are no longer valid/i.test(r.stderr);
    if (r.aborted) throw new AppError('TIMEOUT', 'Processing was cancelled.');
    if (r.timedOut) throw new AppError('TIMEOUT', 'The platform took too long to respond.');
    if (r.code !== 0) throw classifyYtdlpError(r.stderr);
    if (r.stdoutTruncated) throw new AppError('PROCESSING_FAILED', 'The platform returned an unexpectedly large response.');

    let info: VideoInfo;
    try {
      info = JSON.parse(r.stdout) as VideoInfo;
    } catch (err) {
      throw new AppError('PROCESSING_FAILED', 'Could not read the video details returned by the platform.', { cause: err });
    }

    // Posts with several media items (Instagram carousels, X posts with several videos) come back as playlists:
    // deterministically take the FIRST entry that actually has video, and report how many there were.
    let item: ProbeResult['item'];
    if (info._type === 'playlist' || Array.isArray(info.entries)) {
      const videos = (info.entries ?? []).filter((e) => (e.formats ?? []).some(formatHasVideo));
      const entry = videos[0];
      if (!entry) throw new AppError('NO_VIDEO', 'That post does not contain a video.');
      if (videos.length > 1) item = { index: 1, count: videos.length };
      info = { ...entry, title: entry.title ?? info.title, uploader: entry.uploader ?? info.uploader };
    }
    if (!info.formats || info.formats.length === 0) throw new AppError('NO_VIDEO', 'No downloadable video was found at that link.');

    const infoPath = path.join(dir, options.infoName ?? 'info.json');
    await fs.writeFile(infoPath, JSON.stringify(info), { mode: 0o600 });
    const warnings = ytdlpWarnings(r.stderr);
    return { info, infoPath, ...(cookiesRejected ? { cookiesRejected } : {}), ...(item ? { item } : {}), ...(warnings.length ? { warnings } : {}) };
  }

  /**
   * Downloads the given format(s) as separate files (comma format spec) reusing the probed info JSON, so the
   * platform is not queried a second time. Returns paths keyed by format id.
   */
  async download(
    infoPath: string,
    formatSpec: string,
    dir: string,
    maxBytes: number,
    onProgress?: (p: DownloadProgress) => void,
    signal?: AbortSignal,
  ): Promise<Map<string, string>> {
    const args = [
      ...this.baseArgs(),
      '--load-info-json',
      infoPath,
      '-f',
      formatSpec,
      '--paths',
      dir,
      '--output',
      'stream-%(format_id)s.%(ext)s',
      '--restrict-filenames',
      '--no-part',
      '--max-filesize',
      String(maxBytes),
      '--fragment-retries',
      '5',
      '--concurrent-fragments',
      '4',
      '--ffmpeg-location',
      this.opts.ffmpegPath,
      '--newline',
      '--progress',
      '--progress-template',
      `download:${PROGRESS_PREFIX} %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(info.format_id)s`,
      '--print',
      `after_move:${FILE_PREFIX} %(format_id)s %(filepath)s`,
    ];

    const files = new Map<string, string>();
    const handleLine = (line: string) => {
      if (line.startsWith(PROGRESS_PREFIX)) {
        const [, done, total, estimate, formatId] = line.split(' ');
        const downloadedBytes = Number(done);
        const totalBytes = Number(total) || Number(estimate) || undefined;
        if (Number.isFinite(downloadedBytes)) onProgress?.({ downloadedBytes, totalBytes, formatId });
      } else if (line.startsWith(FILE_PREFIX)) {
        const rest = line.slice(FILE_PREFIX.length + 1);
        const space = rest.indexOf(' ');
        if (space > 0) files.set(rest.slice(0, space), rest.slice(space + 1).trim());
      }
    };

    const r = await runProcess(this.opts.binary, args, {
      cwd: dir,
      timeoutMs: this.opts.timeoutMs,
      signal,
      maxStdoutBytes: 1024 * 1024,
      env: this.processEnv(),
      onStdoutLine: handleLine,
      onStderrLine: handleLine,
    });
    if (r.aborted) throw new AppError('TIMEOUT', 'Processing was cancelled.');
    if (r.timedOut) throw new AppError('TIMEOUT', 'Downloading the video took too long.');
    if (r.code !== 0) throw classifyYtdlpError(r.stderr);
    if (/max-filesize|larger than max/i.test(r.stderr + r.stdout)) {
      throw new AppError('TOO_LARGE', 'That video is larger than the configured size limit.');
    }

    // Only trust files that yt-dlp reported AND that live directly inside the job directory.
    const resolvedDir = path.resolve(dir);
    for (const [id, p] of files) {
      const abs = path.resolve(dir, p);
      if (path.dirname(abs) !== resolvedDir) {
        files.delete(id);
        continue;
      }
      files.set(id, abs);
    }
    if (files.size === 0) throw new AppError('PROCESSING_FAILED', 'The video download produced no file.');
    return files;
  }
}

/**
 * The last yt-dlp ERROR line, for server logs only: URLs are reduced to host + path (signed media URLs carry
 * credentials in their query strings), long opaque tokens are masked and the length is capped.
 */
export function summarizeYtdlpError(stderr: string): string | undefined {
  const lines = stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const line = [...lines].reverse().find((l) => l.startsWith('ERROR:')) ?? lines.at(-1);
  if (!line) return undefined;
  const cleaned = line
    .replace(/https?:\/\/[^\s'"<>]+/gi, (u) => {
      try {
        const x = new URL(u);
        return `${x.host}${x.pathname}`;
      } catch {
        return '[url]';
      }
    })
    .replace(/[A-Za-z0-9_-]{60,}/g, '[token]');
  const note = /cookies are no longer valid/i.test(stderr) ? ' [session cookies rejected]' : '';
  return (cleaned.slice(0, 300) + note).trim();
}

/** Maps yt-dlp stderr to an actionable, user-safe error. Never forwards raw stderr to the client. */
export function classifyYtdlpError(stderr: string): AppError {
  const e = classify(stderr);
  const detail = summarizeYtdlpError(stderr);
  return detail ? new AppError(e.code, e.message, { detail }) : e;
}

/** Matches the platform's age / audience gate (Instagram: "This content isn't available to everyone"). */
const AGE_GATE = [
  "isn't available to everyone",
  'isn’t available to everyone',
  "can't be seen by certain audiences",
  'can’t be seen by certain audiences',
  'age-restricted',
  'age restricted',
  'restricted video',
  'confirm your age',
];

function classify(stderr: string): AppError {
  const s = stderr.toLowerCase();
  const has = (...needles: string[]) => needles.some((n) => s.includes(n));

  if (has('larger than max-filesize', 'file is larger than max')) {
    return new AppError('TOO_LARGE', 'That video is larger than the configured size limit.');
  }
  if (has('live event will begin', 'premieres in', 'premiere will begin', 'this live event', 'is_upcoming', 'is currently live', 'live stream recording is not available')) {
    return new AppError('LIVE_UNSUPPORTED', 'Live streams and upcoming premieres are not supported. Try again once the recording is available.');
  }
  if (has('drm protected', 'drm-protected', 'this video is drm')) {
    return new AppError('UNSUPPORTED_CONTENT', 'This video is DRM-protected and cannot be downloaded.');
  }
  if (has('ip address is blocked', 'not available in your country', 'available in your country', 'geo restrict', 'geo-restrict')) {
    return new AppError('PLATFORM_BLOCKED', "The platform blocks this video for the server's network or region (geo-restriction).");
  }
  if (has('http error 403', 'forbidden')) {
    return new AppError('PLATFORM_BLOCKED', 'The platform refused the request (HTTP 403). This is often temporary; try again shortly.');
  }
  if (has('http error 429', 'too many requests', 'rate-limit reached', 'rate limit')) {
    return new AppError(
      'PLATFORM_BLOCKED',
      'The platform is temporarily blocking or rate-limiting requests from the server. Try again later.',
    );
  }
  // Before the generic login check: an age gate is not a private video, and saying so would be misleading.
  if (has(...AGE_GATE)) {
    return new AppError(
      'AGE_RESTRICTED',
      'This video is age-restricted: the platform only shows it to signed-in adult accounts. DownloadPunk downloads as a logged-out viewer, so it cannot access this video.',
    );
  }
  if (
    has(
      'private',
      'login required',
      'log in',
      'login to',
      'you need to log',
      'use --cookies',
      '--cookies-from-browser',
      'authentication',
      'requires authentication',
      'not have permission',
      'sign in to confirm',
    )
  ) {
    return new AppError(
      'PRIVATE_OR_LOGIN_REQUIRED',
      'This video is private, age-restricted or the platform requires a login to view it. Only public videos can be downloaded.',
    );
  }
  if (has('unsupported url', 'no suitable extractor')) return new AppError('UNSUPPORTED_URL', 'That link is not a supported video link.');
  if (has('no video formats', "there's no video", 'no video in this', 'does not contain a video', 'only images', 'no video could be found')) {
    return new AppError('NO_VIDEO', 'That post does not contain a downloadable video.');
  }
  if (
    has(
      'video unavailable',
      'not available',
      'unavailable',
      'has been removed',
      'was deleted',
      'http error 404',
      'http error 410',
      'cannot be found',
      'not found',
      'status code 10204',
    )
  ) {
    return new AppError('UNAVAILABLE', 'That video is unavailable. It may have been removed or restricted.');
  }
  if (has('timed out', 'timeout')) return new AppError('TIMEOUT', 'The platform took too long to respond.');
  return new AppError('EXTRACTION_FAILED', 'The video could not be extracted. The platform may have changed; try again later.');
}
