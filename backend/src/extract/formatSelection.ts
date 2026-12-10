import { AppError } from '../errors.js';
import type { Platform } from '../platforms/detect.js';

/** Subset of a yt-dlp format dict that we rely on. */
export interface YtdlpFormat {
  format_id: string;
  format_note?: string | null;
  format?: string | null;
  ext?: string | null;
  protocol?: string | null;
  vcodec?: string | null;
  acodec?: string | null;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  tbr?: number | null;
  vbr?: number | null;
  abr?: number | null;
  filesize?: number | null;
  filesize_approx?: number | null;
  preference?: number | null;
  quality?: number | null;
  url?: string;
  /** 'SDR', 'HDR10', 'HLG'... when the platform reports it. */
  dynamic_range?: string | null;
  has_drm?: boolean | null;
}

export type VideoCodecFamily = 'h264' | 'hevc' | 'av1' | 'vp9' | 'vp8' | 'unplayable' | 'unknown';
export type AudioCodecFamily = 'aac' | 'mp3' | 'opus' | 'vorbis' | 'ac3' | 'unknown';

export interface FormatSelection {
  video: YtdlpFormat;
  /** Separate audio stream to merge. Undefined when the video format already carries audio (or none exists). */
  audio?: YtdlpFormat;
  /** yt-dlp `-f` expression. A comma downloads the streams as separate files; we merge them ourselves. */
  formatSpec: string;
  videoCodec: VideoCodecFamily;
  audioCodec: AudioCodecFamily | null;
  /** True when the chosen video codec is not natively playable/saveable on iPhone (requires H.264 re-encode). */
  needsVideoTranscode: boolean;
  needsAudioTranscode: boolean;
  /**
   * 'clean-source': a stream that the platform metadata does not mark as watermarked was chosen
   *                 (for TikTok this is the playback stream, not the watermarked "download" stream).
   * 'watermarked':  only watermarked streams were available.
   * 'not-applicable': platform does not burn in a watermark on its download streams.
   */
  watermark: 'clean-source' | 'watermarked' | 'not-applicable';
  estimatedBytes?: number;
  /** True when the platform metadata says the chosen stream(s) carry audio. */
  audioExpected: boolean;
  /** True when any offered stream is marked as carrying audio. False means the platform offered no audio at all. */
  audioOffered: boolean;
  /**
   * Instagram only: the best complete (video + its own audio) stream, used when the separate audio stream of the
   * main selection cannot be retrieved. Lower resolution with the original sound beats a silent higher resolution.
   */
  fallback?: YtdlpFormat;
}

export function videoCodecFamily(vcodec: string | null | undefined): VideoCodecFamily {
  const c = (vcodec ?? '').toLowerCase();
  if (!c || c === 'none') return 'unknown';
  if (c.startsWith('avc') || c === 'h264' || c.startsWith('h264')) return 'h264';
  if (c.startsWith('hvc') || c.startsWith('hev') || c === 'h265' || c.startsWith('hevc') || c === 'bytevc1') return 'hevc';
  if (c.startsWith('av01') || c === 'av1') return 'av1';
  if (c.startsWith('vp09') || c.startsWith('vp9')) return 'vp9';
  if (c.startsWith('vp8')) return 'vp8';
  if (c === 'bytevc2' || c.startsWith('vvc') || c === 'h266') return 'unplayable';
  return 'unknown';
}

export function audioCodecFamily(acodec: string | null | undefined): AudioCodecFamily | null {
  const c = (acodec ?? '').toLowerCase();
  if (c === 'none') return null;
  if (!c) return 'unknown';
  if (c.startsWith('mp4a') || c === 'aac' || c.startsWith('aac')) return 'aac';
  if (c === 'mp3' || c.startsWith('mp4a.40.34') || c.startsWith('mp4a.6b')) return 'mp3';
  if (c.startsWith('opus')) return 'opus';
  if (c.startsWith('vorbis')) return 'vorbis';
  if (c.startsWith('ac-3') || c.startsWith('ac3') || c.startsWith('ec-3') || c.startsWith('eac3')) return 'ac3';
  return 'unknown';
}

/** Codecs iPhone plays and Photos accepts in MP4 without conversion. */
function isIphoneNativeVideo(f: VideoCodecFamily): boolean {
  return f === 'h264' || f === 'hevc';
}
function isIphoneNativeAudio(f: AudioCodecFamily | null): boolean {
  return f === null || f === 'aac' || f === 'mp3' || f === 'ac3';
}

export function isWatermarked(f: YtdlpFormat): boolean {
  const text = `${f.format_id} ${f.format_note ?? ''} ${f.format ?? ''}`.toLowerCase();
  return text.includes('watermark');
}

function hasVideo(f: YtdlpFormat): boolean {
  if (f.vcodec === 'none') return false;
  if (f.vcodec) return true;
  // Unknown vcodec: trust dimensions.
  return Boolean(f.width || f.height);
}

function hasAudio(f: YtdlpFormat): boolean {
  return Boolean(f.acodec) && f.acodec !== 'none';
}

const ALLOWED_PROTOCOLS = new Set(['https', 'http', 'm3u8', 'm3u8_native', 'http_dash_segments', 'https+https', 'dash']);

function usable(f: YtdlpFormat): boolean {
  if (!f.format_id) return false;
  if (f.protocol && !ALLOWED_PROTOCOLS.has(f.protocol)) return false;
  if ((f.ext ?? '') === 'mhtml') return false;
  if ((f.format_note ?? '').toUpperCase().includes('UNPLAYABLE')) return false;
  if ((f.preference ?? 0) <= -100) return false;
  if (f.has_drm) return false; // DRM-protected streams are never downloaded
  return true;
}

const isHdr = (f: YtdlpFormat) => Boolean(f.dynamic_range) && f.dynamic_range!.toUpperCase() !== 'SDR';
/**
 * Platform-specific clean-up of the offered formats before ranking:
 *  - X: its HLS audio renditions ("hls-audio-*") carry no codec label; they are AAC audio-only streams.
 */
function normalizeFor(platform: Platform, formats: YtdlpFormat[]): YtdlpFormat[] {
  if (platform === 'x') {
    return formats.map((f) => (/^hls-audio/i.test(f.format_id) && !f.acodec ? { ...f, vcodec: 'none', acodec: 'mp4a' } : f));
  }
  return formats;
}

const pixels = (f: YtdlpFormat) => (f.width ?? 0) * (f.height ?? 0) || (f.height ?? 0) * (f.height ?? 0);
const bitrate = (f: YtdlpFormat) => f.vbr ?? f.tbr ?? 0;
const size = (f: YtdlpFormat) => f.filesize ?? f.filesize_approx ?? undefined;

/**
 * Order: higher resolution > iPhone-native codec > higher frame rate > H.264 over HEVC unless HEVC carries
 * more data > higher bitrate. Resolution is never sacrificed for codec; a non-native codec is only picked
 * when it is the only way to get the highest resolution (it is then re-encoded to H.264).
 */
export function compareVideo(a: YtdlpFormat, b: YtdlpFormat): number {
  const pa = pixels(a);
  const pb = pixels(b);
  if (pa !== pb) return pb - pa;
  // Same resolution: SDR over HDR (HDR has to be converted for iPhone saving, which would wash out its colours).
  const ha = isHdr(a) ? 1 : 0;
  const hb = isHdr(b) ? 1 : 0;
  if (ha !== hb) return ha - hb;
  const ca = videoCodecFamily(a.vcodec);
  const cb = videoCodecFamily(b.vcodec);
  const na = isIphoneNativeVideo(ca) ? 1 : 0;
  const nb = isIphoneNativeVideo(cb) ? 1 : 0;
  if (na !== nb) return nb - na;
  const fa = Math.round(a.fps ?? 0);
  const fb = Math.round(b.fps ?? 0);
  if (fa !== fb) return fb - fa;
  if (ca !== cb && na && nb) {
    // Prefer universally compatible H.264 unless the HEVC stream has a higher bitrate.
    const h264 = ca === 'h264' ? a : b;
    const hevc = ca === 'hevc' ? a : b;
    const preferHevc = bitrate(hevc) > bitrate(h264);
    const winner = preferHevc ? hevc : h264;
    return winner === a ? -1 : 1;
  }
  // Streams that already include audio avoid a merge step.
  const ma = hasAudio(a) ? 1 : 0;
  const mb = hasAudio(b) ? 1 : 0;
  if (bitrate(a) !== bitrate(b)) return bitrate(b) - bitrate(a);
  if (ma !== mb) return mb - ma;
  if ((a.quality ?? 0) !== (b.quality ?? 0)) return (b.quality ?? 0) - (a.quality ?? 0);
  if (a.format_id === 'hd' && b.format_id === 'sd') return -1;
  if (a.format_id === 'sd' && b.format_id === 'hd') return 1;
  return (b.preference ?? 0) - (a.preference ?? 0);
}

function compareAudio(a: YtdlpFormat, b: YtdlpFormat): number {
  const na = isIphoneNativeAudio(audioCodecFamily(a.acodec)) ? 1 : 0;
  const nb = isIphoneNativeAudio(audioCodecFamily(b.acodec)) ? 1 : 0;
  // Only prefer a native codec when the bitrate difference is small (<= 25%).
  const ba = a.abr ?? a.tbr ?? 0;
  const bb = b.abr ?? b.tbr ?? 0;
  if (na !== nb) {
    const nativeOne = na ? a : b;
    const other = na ? b : a;
    const nb2 = nativeOne.abr ?? nativeOne.tbr ?? 0;
    const ob2 = other.abr ?? other.tbr ?? 0;
    if (!ob2 || nb2 >= ob2 * 0.75) return nativeOne === a ? -1 : 1;
  }
  if (ba !== bb) return bb - ba;
  return (b.preference ?? 0) - (a.preference ?? 0);
}

/**
 * Chooses the best video (+ audio) for the platform.
 *  - TikTok: streams marked watermarked (the "download" address) are excluded whenever any other stream exists.
 *    TikTok's separate "audio" format is the *sound/music* track rather than the clip's own audio, so it is never
 *    merged; video-only TikTok streams are only used if no muxed stream exists.
 *  - Instagram / Facebook: highest-resolution DASH video is combined with the best audio-only stream.
 */
export function selectFormats(platform: Platform, formats: readonly YtdlpFormat[]): FormatSelection {
  const candidates = normalizeFor(platform, formats.filter(usable));
  let videos = candidates.filter(hasVideo);
  if (videos.length === 0) throw new AppError('NO_VIDEO', 'No downloadable video was found at that link.');

  let watermark: FormatSelection['watermark'] = 'not-applicable';
  if (platform === 'tiktok') {
    const clean = videos.filter((f) => !isWatermarked(f) && f.format_id !== 'download');
    if (clean.length > 0) {
      videos = clean;
      watermark = 'clean-source';
    } else {
      watermark = 'watermarked';
    }
    // Prefer streams that carry the clip's own audio.
    const muxed = videos.filter(hasAudio);
    if (muxed.length > 0) videos = muxed;
  }

  // When the platform offers no separate audio stream (e.g. Instagram to some networks), a video-only stream
  // would produce a silent file: prefer streams that carry the clip's own audio.
  if (platform !== 'tiktok' && !candidates.some((f) => !hasVideo(f) && hasAudio(f))) {
    const muxed = videos.filter(hasAudio);
    if (muxed.length > 0) videos = muxed;
  }

  const video = [...videos].sort(compareVideo)[0]!;
  const videoCodec = videoCodecFamily(video.vcodec);

  let audio: YtdlpFormat | undefined;
  if (!hasAudio(video) && platform !== 'tiktok') {
    const audios = candidates.filter((f) => !hasVideo(f) && hasAudio(f));
    audio = [...audios].sort(compareAudio)[0];
  }

  const audioCodec = audio ? audioCodecFamily(audio.acodec) : hasAudio(video) ? audioCodecFamily(video.acodec) : null;
  const needsVideoTranscode = !isIphoneNativeVideo(videoCodec) && videoCodec !== 'unknown';
  const needsAudioTranscode = !isIphoneNativeAudio(audioCodec) && audioCodec !== 'unknown';

  const vs = size(video);
  const as = audio ? size(audio) : 0;
  const estimatedBytes = vs !== undefined && as !== undefined ? vs + as : undefined;

  let fallback: YtdlpFormat | undefined;
  if (platform === 'instagram' && audio) {
    fallback = candidates
      .filter((f) => hasVideo(f) && hasAudio(f) && f !== video)
      .sort(compareVideo)[0];
  }

  return {
    audioExpected: Boolean(audio) || hasAudio(video),
    audioOffered: candidates.some(hasAudio),
    fallback,
    video,
    audio,
    formatSpec: audio ? `${video.format_id},${audio.format_id}` : video.format_id,
    videoCodec,
    audioCodec,
    needsVideoTranscode,
    needsAudioTranscode,
    watermark,
    estimatedBytes,
  };
}
