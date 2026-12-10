import type { Platform } from '../platforms/detect.js';
import { assertPublicHost, systemResolver, type HostResolver } from '../net/ssrf.js';
import type { YtdlpFormat } from './formatSelection.js';

/** CDN hosts we are willing to probe directly, per platform (suffix match on a dot boundary). */
const CDN_SUFFIXES: Record<Platform, readonly string[]> = {
  facebook: ['.fbcdn.net'],
  instagram: ['.cdninstagram.com', '.fbcdn.net'],
  tiktok: [],
  // X serves its MP4 / GIF variants from video.twimg.com.
  x: ['.twimg.com'],
};

export interface RemoteProber {
  probeRemote(
    url: string,
    userAgent: string | undefined,
    signal?: AbortSignal,
    opts?: { allowHost?: (hostname: string) => boolean },
  ): Promise<{ videoCodec?: string; audioCodec?: string; width?: number; height?: number; fps?: number; videoKbps?: number; durationSec?: number } | null>;
}

/** True for a host on one of the platform's allow-listed CDN domains (suffix match on a dot boundary). */
export function isProbeableCdnHost(platform: Platform, hostname: string): boolean {
  const host = hostname.toLowerCase();
  return CDN_SUFFIXES[platform].some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
}

export function isProbeableCdnUrl(platform: Platform, url: string | undefined): boolean {
  if (!url) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return false;
  return isProbeableCdnHost(platform, u.hostname);
}

const needsProbe = (f: YtdlpFormat) => (!f.vcodec || f.vcodec === 'unknown') && !f.height;
/** X labels resolution but not codecs of its progressive MP4s ("http-*"), so whether they carry audio is unknown. */
const needsProbeX = (f: YtdlpFormat) => (!f.vcodec || f.vcodec === 'unknown') && f.format_id.startsWith('http');
const area = (f: YtdlpFormat) => (f.width ?? 0) * (f.height ?? 0);

/**
 * Some platform formats (notably Facebook's progressive "hd"/"sd" streams) carry no codec or resolution
 * metadata. Without it we might re-encode a VP9 DASH stream even though an equally sharp H.264 stream exists.
 * This reads the stream headers of those formats (only on allow-listed platform CDNs, at most `limit` probes).
 */
export async function enrichUnknownFormats(
  platform: Platform,
  formats: YtdlpFormat[],
  prober: RemoteProber,
  opts: { signal?: AbortSignal; resolver?: HostResolver; limit?: number } = {},
): Promise<YtdlpFormat[]> {
  const wanted = platform === 'x' ? needsProbeX : needsProbe;
  // Highest resolutions first: those are the candidates the selection will consider.
  const targets = formats
    .filter((f) => wanted(f) && isProbeableCdnUrl(platform, f.url))
    .sort((a, b) => area(b) - area(a))
    .slice(0, opts.limit ?? 3);
  await Promise.all(
    targets.map(async (f) => {
      try {
        await assertPublicHost(new URL(f.url!).hostname, opts.resolver ?? systemResolver);
      } catch {
        return;
      }
      const ua = (f as { http_headers?: Record<string, string> }).http_headers?.['User-Agent'];
      // The prober connects through a pinning proxy limited to this platform's CDN hosts (see net/egress.ts).
      const info = await prober.probeRemote(f.url!, ua, opts.signal, { allowHost: (h) => isProbeableCdnHost(platform, h) });
      if (!info?.videoCodec) return;
      f.vcodec = info.videoCodec;
      f.acodec = info.audioCodec ?? 'none';
      if (info.width) f.width = info.width;
      if (info.height) f.height = info.height;
      if (info.fps) f.fps = info.fps;
      if (info.videoKbps) f.vbr = info.videoKbps;
      if (info.durationSec) (f as YtdlpFormat & { duration?: number }).duration = info.durationSec;
    }),
  );
  return formats;
}
