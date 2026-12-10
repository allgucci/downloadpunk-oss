/** A supported video source. */
export type Platform = 'tiktok' | 'instagram' | 'facebook' | 'x';

export const PLATFORM_LABEL: Record<Platform, string> = {
  tiktok: 'TikTok',
  instagram: 'Instagram',
  facebook: 'Facebook',
  x: 'X',
};

/** Order of the supported-platform indicators. */
export const PLATFORMS: Platform[] = ['tiktok', 'instagram', 'facebook', 'x'];

/** True for a value that names a supported platform (e.g. when reading history saved by an older version). */
export function isPlatform(value: unknown): value is Platform {
  return typeof value === 'string' && (PLATFORMS as string[]).includes(value);
}

const HOSTS: Record<Platform, string[]> = {
  tiktok: ['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'],
  instagram: ['instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am', 'www.instagr.am'],
  facebook: [
    'facebook.com',
    'www.facebook.com',
    'm.facebook.com',
    'mbasic.facebook.com',
    'web.facebook.com',
    'touch.facebook.com',
    'fb.com',
    'www.fb.com',
    'fb.watch',
    'www.fb.watch',
  ],
  x: ['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com', 'm.twitter.com', 't.co'],
};

const BARE =
  /(?:^|[\s(])((?:(?:www|m|vm|vt|web|mbasic|mobile)\.)?(?:tiktok\.com|instagram\.com|instagr\.am|facebook\.com|fb\.watch|fb\.com|x\.com|twitter\.com)\/\S*)/i;

/** Finds the first URL in pasted text (share sheets often add a caption around the link). */
export function extractUrl(text: string): string | null {
  const t = text.trim().slice(0, 4096);
  if (!t) return null;
  let candidate = t.match(/https?:\/\/[^\s<>"'`]+/i)?.[0];
  if (!candidate) {
    const bare = t.match(BARE)?.[1];
    if (bare) candidate = `https://${bare}`;
  }
  return candidate ? candidate.replace(/[)\]}>.,!?;:'"’”]+$/, '') : null;
}

export interface Detected {
  platform: Platform;
  url: string;
  /** Normalised key used for client-side duplicate suppression. */
  key: string;
}

const KEEP_PARAMS = ['v', 'story_fbid', 'id'];

/** X: a post (status) link or a t.co short link. */
function xPost(u: URL, host: string, path: string): Detected | null {
  const seg = path.split('/').filter(Boolean);
  if (host === 't.co') return seg.length === 1 ? { platform: 'x', url: u.toString(), key: `x-short:${seg[0]}` } : null;
  const i = seg.findIndex((s) => s === 'status' || s === 'statuses');
  const id = i >= 0 ? seg[i + 1] : undefined;
  if (!id || !/^\d{5,30}$/.test(id)) return null;
  const video = seg[i + 2] === 'video' && /^[1-4]$/.test(seg[i + 3] ?? '') ? `:v${seg[i + 3]}` : '';
  return { platform: 'x', url: u.toString(), key: `x:${id}${video}` };
}

/**
 * Lightweight client-side detection for instant feedback. The server performs the authoritative validation.
 */
export function detectPlatform(text: string): Detected | null {
  const raw = extractUrl(text);
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  const platform = (Object.keys(HOSTS) as Platform[]).find((p) => HOSTS[p].includes(host));
  if (!platform) return null;
  const path = u.pathname.replace(/\/+$/, '') || '/';
  if (path === '/') return null;
  if (platform === 'x') return xPost(u, host, path);
  const params = KEEP_PARAMS.filter((k) => u.searchParams.has(k))
    .map((k) => `${k}=${u.searchParams.get(k)}`)
    .join('&');
  const key = `${host.replace(/^(www|m|mbasic|web|touch)\./, '')}${path.replace(/^\/reels\//, '/reel/')}${params ? `?${params}` : ''}`;
  return { platform, url: raw, key };
}
