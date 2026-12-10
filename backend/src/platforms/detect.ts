import { AppError } from '../errors.js';

export type Platform = 'tiktok' | 'instagram' | 'facebook' | 'x';

export interface ParsedVideoUrl {
  platform: Platform;
  /** Normalised https URL with tracking parameters removed. */
  url: string;
  /** True for share/short links that must be resolved by following redirects. */
  isShort: boolean;
  /** Platform content id when it can be read from the URL. */
  id?: string;
  /** Stable key used to de-duplicate repeated submissions of the same video. */
  dedupeKey: string;
  /** X: 1-based video index from a /video/N link (a post can hold several videos). */
  itemIndex?: number;
}

const HOSTS: Record<Platform, ReadonlySet<string>> = {
  tiktok: new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com']),
  instagram: new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am', 'www.instagr.am']),
  facebook: new Set([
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
  ]),
  x: new Set(['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com', 'm.twitter.com', 't.co']),
};

/** Human list of the supported platforms, for messages. */
export const SUPPORTED_PLATFORMS_TEXT = 'TikTok, Instagram, Facebook or X';

export const MAX_URL_LENGTH = 2048;
const MAX_INPUT_LENGTH = 4096;

/** Returns the platform an exact (lower-case) hostname belongs to, or null. Never uses suffix matching. */
export function platformForHost(hostname: string): Platform | null {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  for (const [platform, hosts] of Object.entries(HOSTS) as [Platform, ReadonlySet<string>][]) {
    if (hosts.has(host)) return platform;
  }
  return null;
}

const TRAILING_PUNCTUATION = /[)\]}>.,!?;:'"’”]+$/;
const BARE_DOMAIN =
  /(?:^|[\s(])((?:(?:www|m|vm|vt|web|mbasic|mobile)\.)?(?:tiktok\.com|instagram\.com|instagr\.am|facebook\.com|fb\.watch|fb\.com|x\.com|twitter\.com)\/\S*)/i;

/**
 * Pulls the first URL out of pasted text. Share sheets often paste text like
 * "Check out this video! https://vm.tiktok.com/ZM123/" so we cannot require a bare URL.
 */
export function extractUrlCandidate(input: string): string | null {
  if (typeof input !== 'string') return null;
  const text = input.trim().slice(0, MAX_INPUT_LENGTH);
  if (!text) return null;
  const explicit = text.match(/https?:\/\/[^\s<>"'`]+/i);
  let candidate = explicit?.[0];
  if (!candidate) {
    const bare = text.match(BARE_DOMAIN);
    if (bare?.[1]) candidate = `https://${bare[1]}`;
  }
  if (!candidate) return null;
  return candidate.replace(TRAILING_PUNCTUATION, '');
}

function fail(code: 'INVALID_URL' | 'UNSUPPORTED_URL' | 'UNSUPPORTED_CONTENT', message: string): never {
  throw new AppError(code, message);
}

function pathSegments(u: URL): string[] {
  return u.pathname.split('/').filter(Boolean);
}

function build(base: string, params?: Record<string, string>): string {
  const u = new URL(base);
  if (params) for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

const SAFE_SEGMENT = /^[A-Za-z0-9._@-]{1,100}$/;
const SHORTCODE = /^[A-Za-z0-9_-]{5,64}$/;
const NUMERIC_ID = /^\d{5,30}$/;
const SHORT_CODE = /^[A-Za-z0-9_-]{3,64}$/;

function parseTikTok(u: URL): ParsedVideoUrl {
  const host = u.hostname;
  const seg = pathSegments(u);

  if (host === 'vm.tiktok.com' || host === 'vt.tiktok.com') {
    if (seg.length === 1 && SHORT_CODE.test(seg[0]!)) {
      const url = `https://${host}/${seg[0]}/`;
      return { platform: 'tiktok', url, isShort: true, dedupeKey: `tiktok-short:${seg[0]}` };
    }
    fail('INVALID_URL', 'That TikTok short link looks incomplete.');
  }

  // www.tiktok.com/t/ZT8abc/
  if (seg[0] === 't' && seg.length === 2 && SHORT_CODE.test(seg[1]!)) {
    const url = `https://www.tiktok.com/t/${seg[1]}/`;
    return { platform: 'tiktok', url, isShort: true, dedupeKey: `tiktok-short:${seg[1]}` };
  }

  // /@user/video/123, /@user/photo/123
  if (seg.length >= 3 && seg[0]!.startsWith('@') && (seg[1] === 'video' || seg[1] === 'photo')) {
    const user = seg[0]!;
    const id = seg[2]!;
    if (!SAFE_SEGMENT.test(user) || !NUMERIC_ID.test(id)) fail('INVALID_URL', 'That TikTok link looks malformed.');
    if (seg[1] === 'photo') fail('UNSUPPORTED_CONTENT', 'TikTok photo slideshows are not videos and are not supported.');
    return { platform: 'tiktok', url: `https://www.tiktok.com/${user}/video/${id}`, isShort: false, id, dedupeKey: `tiktok:${id}` };
  }

  // m.tiktok.com/v/123.html, /embed/v2/123, /embed/123, /share/video/123
  let id: string | undefined;
  if (seg[0] === 'v' && seg[1]) id = seg[1].replace(/\.html$/, '');
  else if (seg[0] === 'embed') id = seg[1] === 'v2' ? seg[2] : seg[1];
  else if (seg[0] === 'share' && seg[1] === 'video') id = seg[2];
  if (id && NUMERIC_ID.test(id)) {
    // Same canonical form yt-dlp builds internally when the username is unknown.
    return { platform: 'tiktok', url: `https://www.tiktok.com/@_/video/${id}`, isShort: false, id, dedupeKey: `tiktok:${id}` };
  }

  fail('UNSUPPORTED_URL', 'Paste a link to a single TikTok video (profiles, sounds and tags are not supported).');
}

function parseInstagram(u: URL): ParsedVideoUrl {
  const seg = pathSegments(u);
  const kinds: Record<string, 'p' | 'reel' | 'tv'> = { p: 'p', reel: 'reel', reels: 'reel', tv: 'tv' };

  if (seg[0] === 'stories' || seg[0] === 'highlights') {
    fail('UNSUPPORTED_CONTENT', 'Instagram stories require a login and are not supported.');
  }

  // instagram.com/share/reel/BAxyz/ and /share/p/... are redirecting share links.
  if (seg[0] === 'share') {
    const code = seg.length === 3 ? seg[2] : seg[1];
    if (code && SHORT_CODE.test(code) && seg.length <= 3) {
      const url = `https://www.instagram.com/${seg.slice(0, seg.length).join('/')}/`;
      return { platform: 'instagram', url, isShort: true, dedupeKey: `instagram-share:${code}` };
    }
    fail('INVALID_URL', 'That Instagram share link looks incomplete.');
  }

  let kind: 'p' | 'reel' | 'tv' | undefined;
  let code: string | undefined;
  if (seg[0] && kinds[seg[0]]) {
    kind = kinds[seg[0]];
    code = seg[1];
  } else if (seg.length >= 3 && seg[1] && kinds[seg[1]] && SAFE_SEGMENT.test(seg[0]!)) {
    // instagram.com/<username>/reel/<code>/
    kind = kinds[seg[1]];
    code = seg[2];
  }
  if (kind && code) {
    if (!SHORTCODE.test(code)) fail('INVALID_URL', 'That Instagram link looks malformed.');
    return { platform: 'instagram', url: `https://www.instagram.com/${kind}/${code}/`, isShort: false, id: code, dedupeKey: `instagram:${code}` };
  }
  fail('UNSUPPORTED_URL', 'Paste a link to an Instagram post or reel (profiles are not supported).');
}

function parseFacebook(u: URL): ParsedVideoUrl {
  const host = u.hostname;
  const seg = pathSegments(u);

  if (host === 'fb.watch' || host === 'www.fb.watch') {
    if (seg.length === 1 && SHORT_CODE.test(seg[0]!)) {
      return { platform: 'facebook', url: `https://fb.watch/${seg[0]}/`, isShort: true, dedupeKey: `facebook-short:${seg[0]}` };
    }
    fail('INVALID_URL', 'That fb.watch link looks incomplete.');
  }

  // facebook.com/share/v/<code>/, /share/r/<code>/, /share/p/<code>/, /share/<code>/
  if (seg[0] === 'share') {
    const code = seg.length === 3 ? seg[2] : seg[1];
    if (code && SHORT_CODE.test(code) && seg.length <= 3 && (seg.length === 2 || /^[a-z]$/.test(seg[1]!))) {
      const url = `https://www.facebook.com/${seg.join('/')}/`;
      return { platform: 'facebook', url, isShort: true, dedupeKey: `facebook-share:${code}` };
    }
    fail('INVALID_URL', 'That Facebook share link looks incomplete.');
  }

  const qp = (name: string) => u.searchParams.get(name) ?? undefined;
  const www = 'https://www.facebook.com';

  // /watch/?v=123, /watch?v=123, /watch/live/?v=123, /video.php?v=123
  if (seg[0] === 'watch' || (seg[0] === 'video.php' && seg.length === 1)) {
    const v = qp('v');
    if (v && NUMERIC_ID.test(v)) {
      return { platform: 'facebook', url: build(`${www}/watch/`, { v }), isShort: false, id: v, dedupeKey: `facebook:${v}` };
    }
    fail('INVALID_URL', 'That Facebook video link is missing its video id.');
  }

  // /reel/123 and /reels/123 (yt-dlp only recognises the singular form)
  if ((seg[0] === 'reel' || seg[0] === 'reels') && seg[1]) {
    if (!NUMERIC_ID.test(seg[1])) fail('INVALID_URL', 'That Facebook reel link looks malformed.');
    return { platform: 'facebook', url: `${www}/reel/${seg[1]}`, isShort: false, id: seg[1], dedupeKey: `facebook:${seg[1]}` };
  }

  // /<page>/videos/123 or /<page>/videos/<slug>/123
  const vIdx = seg.indexOf('videos');
  if (vIdx >= 0 && vIdx <= 1) {
    const rest = seg.slice(vIdx + 1);
    const id = [...rest].reverse().find((s) => NUMERIC_ID.test(s));
    if (!id) fail('INVALID_URL', 'That Facebook video link is missing its video id.');
    if (vIdx === 0) {
      // facebook.com/videos/123 has no page segment, which yt-dlp's URL pattern requires; /watch/?v= is equivalent.
      return { platform: 'facebook', url: build(`${www}/watch/`, { v: id }), isShort: false, id, dedupeKey: `facebook:${id}` };
    }
    if (!seg.slice(0, vIdx + 1 + rest.indexOf(id) + 1).every((s) => SAFE_SEGMENT.test(s))) {
      fail('INVALID_URL', 'That Facebook link looks malformed.');
    }
    const p = seg.slice(0, vIdx + 1 + rest.indexOf(id) + 1).join('/');
    return { platform: 'facebook', url: `${www}/${p}/`, isShort: false, id, dedupeKey: `facebook:${id}` };
  }

  // Posts that may contain a video: /<page>/posts/<id>, /groups/<g>/permalink/<id>, /groups/<g>/posts/<id>
  const postIdx = seg.findIndex((s) => s === 'posts' || s === 'permalink');
  if (postIdx >= 1 && postIdx <= 2 && seg[postIdx + 1] && seg.slice(0, postIdx + 2).every((s) => SAFE_SEGMENT.test(s))) {
    const p = seg.slice(0, postIdx + 2).join('/');
    return { platform: 'facebook', url: `${www}/${p}/`, isShort: false, dedupeKey: `facebook-post:${p}` };
  }

  // /story.php?story_fbid=..&id=.. and /permalink.php?story_fbid=..&id=..
  if ((seg[0] === 'story.php' || seg[0] === 'permalink.php') && seg.length === 1) {
    const storyFbid = qp('story_fbid');
    const id = qp('id');
    if (storyFbid && id && /^[A-Za-z0-9_-]{3,100}$/.test(storyFbid) && /^\d{1,30}$/.test(id)) {
      return {
        platform: 'facebook',
        url: build(`${www}/${seg[0]}`, { story_fbid: storyFbid, id }),
        isShort: false,
        dedupeKey: `facebook-story:${storyFbid}:${id}`,
      };
    }
    fail('INVALID_URL', 'That Facebook post link is missing its ids.');
  }

  fail('UNSUPPORTED_URL', 'Paste a link to a single Facebook video, reel or post containing a video.');
}

const X_USER = /^[A-Za-z0-9_]{1,30}$/;
const T_CO = /^[A-Za-z0-9]{4,20}$/;

function parseX(u: URL): ParsedVideoUrl {
  const seg = pathSegments(u);

  // t.co/<code>: X's link shortener. Resolved by following validated redirects (only to allow-listed hosts).
  if (u.hostname === 't.co') {
    if (seg.length === 1 && T_CO.test(seg[0]!)) {
      return { platform: 'x', url: `https://t.co/${seg[0]}`, isShort: true, dedupeKey: `x-short:${seg[0]}` };
    }
    fail('INVALID_URL', 'That t.co link looks incomplete.');
  }

  if (seg[0] === 'i' && seg[1] === 'spaces') fail('UNSUPPORTED_CONTENT', 'X Spaces are live audio rooms, not videos, and are not supported.');
  if (seg[0] === 'i' && seg[1] === 'broadcasts') fail('UNSUPPORTED_CONTENT', 'X live broadcasts are not supported. Paste a link to a post with a recorded video.');

  // /<user>/status/<id>, /i/status/<id>, /i/web/status/<id>, /statuses/<id>, optionally /video/<n> or /photo/<n>
  const sIdx = seg.findIndex((p) => p === 'status' || p === 'statuses');
  if (sIdx >= 0 && sIdx <= 2 && seg[sIdx + 1]) {
    const id = seg[sIdx + 1]!;
    if (!NUMERIC_ID.test(id)) fail('INVALID_URL', 'That X post link looks malformed.');
    const user = sIdx === 1 && seg[0] !== 'i' && X_USER.test(seg[0]!) ? seg[0]! : 'i';
    // /video/N selects one video of a multi-video post; /photo/N (how GIFs are often linked) means the whole post.
    let itemIndex: number | undefined;
    if (seg[sIdx + 2] === 'video' && /^[1-4]$/.test(seg[sIdx + 3] ?? '')) itemIndex = Number(seg[sIdx + 3]);
    const url = `https://x.com/${user}/status/${id}${itemIndex ? `/video/${itemIndex}` : ''}`;
    return { platform: 'x', url, isShort: false, id, dedupeKey: `x:${id}${itemIndex ? `:v${itemIndex}` : ''}`, ...(itemIndex ? { itemIndex } : {}) };
  }

  fail('UNSUPPORTED_URL', 'Paste a link to a single X post with a video (profiles, lists and searches are not supported).');
}

/**
 * Validates and normalises a pasted URL. Only exact allow-listed hosts are accepted, credentials and
 * custom ports are rejected, and tracking parameters are dropped. Throws AppError on rejection.
 */
export function parseVideoUrl(input: string): ParsedVideoUrl {
  const candidate = extractUrlCandidate(input);
  if (!candidate) fail('INVALID_URL', 'Paste a ' + SUPPORTED_PLATFORMS_TEXT + ' video link.');
  if (candidate.length > MAX_URL_LENGTH) fail('INVALID_URL', 'That link is too long.');

  let u: URL;
  try {
    u = new URL(candidate);
  } catch {
    fail('INVALID_URL', 'That does not look like a valid link.');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') fail('INVALID_URL', 'Only web links are supported.');
  if (u.username || u.password) fail('INVALID_URL', 'Links containing credentials are not allowed.');
  if (u.port && u.port !== '443' && u.port !== '80') fail('INVALID_URL', 'Links with custom ports are not allowed.');

  u.protocol = 'https:';
  u.port = '';
  u.hostname = u.hostname.toLowerCase().replace(/\.$/, '');

  const platform = platformForHost(u.hostname);
  if (!platform) fail('UNSUPPORTED_URL', 'Only ' + SUPPORTED_PLATFORMS_TEXT + ' links are supported.');

  switch (platform) {
    case 'tiktok':
      return parseTikTok(u);
    case 'instagram':
      return parseInstagram(u);
    case 'facebook':
      return parseFacebook(u);
    case 'x':
      return parseX(u);
  }
}

/** Like parseVideoUrl but returns null instead of throwing. */
export function tryParseVideoUrl(input: string): ParsedVideoUrl | null {
  try {
    return parseVideoUrl(input);
  } catch {
    return null;
  }
}
