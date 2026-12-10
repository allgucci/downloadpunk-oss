import { AppError } from '../errors.js';
import { withPinnedProxy, type PinnedProxyOptions } from '../net/egress.js';
import { sampleProcessCpu, type CpuUsage } from '../util/cpuSampler.js';
import { runProcess } from '../util/process.js';

export interface MediaProbe {
  width: number;
  height: number;
  /** Display dimensions after applying rotation metadata. */
  displayWidth: number;
  displayHeight: number;
  fps?: number;
  videoCodec: string;
  audioCodec?: string;
  durationSec?: number;
  sizeBytes?: number;
  bitRate?: number;
  pixFmt?: string;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  pix_fmt?: string;
  tags?: Record<string, string>;
  side_data_list?: { rotation?: number }[];
  disposition?: { attached_pic?: number };
}

export interface RemoteProbeOptions {
  /** Hosts the probe may connect to (port 443 only). Defaults to the URL's own hostname. */
  allowHost?: (hostname: string) => boolean;
  /** Overrides for the pinning proxy (tests). */
  proxy?: Omit<PinnedProxyOptions, 'allowHost'>;
  /** Extra ffprobe input options (tests, e.g. a local certificate). */
  extraArgs?: string[];
}

function parseRate(rate?: string): number | undefined {
  if (!rate) return undefined;
  const [n, d] = rate.split('/').map(Number);
  if (!n || !d) return undefined;
  const v = n / d;
  return Number.isFinite(v) && v > 0 && v < 1000 ? Math.round(v * 100) / 100 : undefined;
}

export class Ffmpeg {
  constructor(
    private readonly ffmpegPath: string,
    private readonly ffprobePath: string,
    private readonly timeoutMs: number,
    /** libx264 preset used only when a conversion is unavoidable. */
    private readonly x264Preset = 'veryfast',
    /** Thread count for decoding/encoding; undefined keeps FFmpeg's automatic choice (the default). */
    private readonly threads?: number,
  ) {}

  async version(): Promise<string | null> {
    try {
      const r = await runProcess(this.ffmpegPath, ['-hide_banner', '-version'], { timeoutMs: 15_000 });
      return r.code === 0 ? (r.stdout.split('\n')[0] ?? '').trim() : null;
    } catch {
      return null;
    }
  }

  async probe(file: string, signal?: AbortSignal): Promise<MediaProbe> {
    const r = await runProcess(
      this.ffprobePath,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
      { timeoutMs: 60_000, signal, maxStdoutBytes: 4 * 1024 * 1024 },
    );
    if (r.code !== 0) throw new AppError('PROCESSING_FAILED', 'Could not inspect the downloaded video.');
    const data = JSON.parse(r.stdout) as { streams?: FfprobeStream[]; format?: { duration?: string; size?: string; bit_rate?: string } };
    const v = data.streams?.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
    const a = data.streams?.find((s) => s.codec_type === 'audio');
    if (!v || !v.width || !v.height) throw new AppError('NO_VIDEO', 'The downloaded file does not contain a video stream.');
    const rotation = Math.abs(Number(v.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? v.tags?.['rotate'] ?? 0));
    const swap = rotation === 90 || rotation === 270;
    return {
      width: v.width,
      height: v.height,
      displayWidth: swap ? v.height : v.width,
      displayHeight: swap ? v.width : v.height,
      fps: parseRate(v.avg_frame_rate) ?? parseRate(v.r_frame_rate),
      videoCodec: v.codec_name ?? 'unknown',
      audioCodec: a?.codec_name,
      durationSec: data.format?.duration ? Number(data.format.duration) : undefined,
      sizeBytes: data.format?.size ? Number(data.format.size) : undefined,
      bitRate: data.format?.bit_rate ? Number(data.format.bit_rate) : undefined,
      pixFmt: v.pix_fmt,
    };
  }

  /**
   * Reads codec/dimensions of a remote stream (headers only). Used for platform formats whose metadata is
   * missing (e.g. Facebook's progressive "hd"/"sd" streams). Only https is allowed - ffmpeg is prevented from
   * following the URL to any other protocol (file:, concat:, etc.). Callers must validate the host first.
   *
   * ffprobe does its own networking, so it is pointed at a short-lived local CONNECT proxy that only reaches allowed
   * hosts and connects to addresses validated inside its own DNS lookup (DNS pinning, see net/egress.ts).
   */
  async probeRemote(url: string, userAgent: string | undefined, signal?: AbortSignal, opts: RemoteProbeOptions = {}): Promise<{ videoCodec?: string; audioCodec?: string; width?: number; height?: number; fps?: number; videoKbps?: number; durationSec?: number } | null> {
    if (!url.startsWith('https://')) return null;
    let host: string;
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return null;
    }
    const allowHost = opts.allowHost ?? ((h: string) => h === host);
    if (!allowHost(host)) return null;
    try {
      const r = await withPinnedProxy(
        {
          allowHost,
          onRefused: (h, reason) => console.warn(`[egress] probe tunnel to ${h} refused: ${reason}`),
          ...opts.proxy,
        },
        (proxyUrl) => {
          const args = ['-v', 'error', '-protocol_whitelist', 'https,tls,tcp,httpproxy', '-http_proxy', proxyUrl, '-rw_timeout', '10000000'];
          args.push(...(opts.extraArgs ?? []), '-print_format', 'json', '-show_streams', '-show_format');
          if (userAgent) args.push('-user_agent', userAgent);
          args.push(url);
          // FFmpeg skips a proxy for hosts listed in no_proxy, and would fall back to *_proxy variables: remove them all.
          const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(no|https?|all)_proxy$/i.test(k)));
          return runProcess(this.ffprobePath, args, { timeoutMs: 20_000, signal, maxStdoutBytes: 1024 * 1024, env });
        },
      );
      if (r.code !== 0) return null;
      const data = JSON.parse(r.stdout) as { streams?: FfprobeStream[]; format?: { duration?: string } };
      const v = data.streams?.find((st) => st.codec_type === 'video' && !st.disposition?.attached_pic);
      const a = data.streams?.find((st) => st.codec_type === 'audio');
      if (!v) return null;
      const br = Number((v as { bit_rate?: string }).bit_rate);
      const dur = Number(data.format?.duration);
      return {
        videoCodec: v.codec_name,
        audioCodec: a?.codec_name,
        width: v.width,
        height: v.height,
        fps: parseRate(v.avg_frame_rate),
        videoKbps: Number.isFinite(br) && br > 0 ? br / 1000 : undefined,
        durationSec: Number.isFinite(dur) && dur > 0 ? dur : undefined,
      };
    } catch {
      return null;
    }
  }

  /**
   * Builds the final MP4. Streams are copied bit-for-bit whenever the codec is iPhone compatible
   * (H.264/HEVC video, AAC/MP3/AC-3 audio); only incompatible streams are converted.
   */
  async finalize(
    input: { video: string; audio?: string },
    output: string,
    plan: { transcodeVideo: boolean; transcodeAudio: boolean; videoCodec: string; durationSec?: number },
    signal?: AbortSignal,
    onProgress?: (fraction: number) => void,
  ): Promise<CpuUsage | undefined> {
    const threads = this.threads ? ['-threads', String(this.threads)] : [];
    const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-y', ...threads, '-i', input.video];
    if (input.audio) args.push('-i', input.audio);
    args.push('-map', '0:v:0');
    args.push('-map', input.audio ? '1:a:0' : '0:a:0?');

    if (plan.transcodeVideo) {
      // Only reached when the source has no iPhone-compatible codec: high-quality H.264, original frame rate kept.
      args.push('-c:v', 'libx264', '-preset', this.x264Preset, '-crf', '17', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-tag:v', 'avc1', ...threads);
    } else {
      args.push('-c:v', 'copy');
      if (plan.videoCodec === 'hevc') args.push('-tag:v', 'hvc1'); // iOS/QuickTime require the hvc1 tag
      if (plan.videoCodec === 'h264') args.push('-tag:v', 'avc1');
    }
    if (plan.transcodeAudio) args.push('-c:a', 'aac', '-b:a', '256k');
    else args.push('-c:a', 'copy');

    // Paths are absolute and generated by us (never user input), so they cannot be mistaken for options.
    args.push('-movflags', '+faststart', '-f', 'mp4', output);

    const duration = plan.durationSec && plan.durationSec > 0 ? plan.durationSec : undefined;
    let sampler: ReturnType<typeof sampleProcessCpu> | undefined;
    const r = await runProcess(this.ffmpegPath, args, {
      timeoutMs: this.timeoutMs,
      signal,
      onSpawn: (pid) => {
        sampler = sampleProcessCpu(pid);
      },
      maxStdoutBytes: 64 * 1024,
      onStdoutLine: (line) => {
        // -progress emits key=value lines; out_time_us is the position written so far.
        const m = /^out_time_us=(\d+)/.exec(line);
        if (m && duration && onProgress) onProgress(Math.min(1, Number(m[1]) / 1e6 / duration));
      },
    });
    const cpu = sampler?.stop();
    if (r.aborted) throw new AppError('TIMEOUT', 'Processing was cancelled.');
    if (r.timedOut) throw new AppError('TIMEOUT', 'Preparing the video took too long.');
    if (r.code !== 0) {
      throw new AppError('PROCESSING_FAILED', 'Could not prepare an iPhone-compatible MP4.', { cause: new Error(r.stderr.slice(-2000)) });
    }
    return cpu;
  }
}
