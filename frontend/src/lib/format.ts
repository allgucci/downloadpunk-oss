import type { JobResultView } from './api';

export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export function formatDuration(sec: number | undefined): string {
  if (sec === undefined || !Number.isFinite(sec) || sec < 0) return '—';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

/** "1080p", "4K"... based on the shorter side, which is what people mean for vertical video too. */
export function qualityLabel(width: number, height: number): string {
  const short = Math.min(width, height);
  if (short >= 2160) return '4K';
  if (short >= 1440) return '1440p';
  if (short >= 1080) return '1080p';
  if (short >= 720) return '720p';
  if (short >= 540) return `${short}p`;
  return `${short}p`;
}

export function codecLabel(codec: string | undefined): string {
  switch ((codec ?? '').toLowerCase()) {
    case 'h264':
      return 'H.264';
    case 'hevc':
      return 'HEVC';
    case 'aac':
      return 'AAC';
    case 'mp3':
      return 'MP3';
    case '':
      return 'none';
    default:
      return (codec ?? '').toUpperCase();
  }
}

export function formatFps(fps: number | undefined): string {
  if (!fps) return '—';
  return Math.abs(fps - Math.round(fps)) < 0.01 ? `${Math.round(fps)}` : fps.toFixed(2);
}

/**
 * Explains a missing or substituted soundtrack. Never claims the original video is silent unless the platform
 * reported it (status 'none'). Returns null when there is nothing to say.
 */
export function audioNote(r: Pick<JobResultView, 'audioCodec' | 'audioStatus' | 'audioFallback' | 'width' | 'height'>, platformLabel: string): string | null {
  if (r.audioFallback && r.audioCodec) {
    return `The separate ${platformLabel} audio stream could not be retrieved, so a ${r.width}×${r.height} stream that includes the original sound was used.`;
  }
  if (r.audioCodec) return null;
  switch (r.audioStatus) {
    case 'unavailable':
      return `Audio could not be retrieved from ${platformLabel}. This download contains video only. ${platformLabel} did not provide an audio stream to the server: the original may be silent, or its audio (often licensed music) may be withheld in the server's region.`;
    case 'retrieval-failed':
      return 'The audio stream could not be downloaded. This download contains video only.';
    case 'merge-failed':
      return 'Audio was downloaded but could not be added to the file. This download contains video only.';
    default:
      return 'This video has no audio track.';
  }
}

/**
 * Usage and bandwidth figures use DECIMAL units everywhere (1 MB = 1,000,000 bytes, 1 GB = 1,000,000,000 bytes),
 * the convention cloud providers bill in. (formatBytes above describes file sizes in binary units, as phones do.)
 */
export function formatDataSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(bytes >= 1e11 ? 0 : 2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(bytes >= 1e8 ? 0 : 1)} MB`;
  if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(0)} kB`;
  return `${bytes} B`;
}
