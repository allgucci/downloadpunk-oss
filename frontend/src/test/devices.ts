/**
 * Simulated browser profiles for jsdom tests (user agent + capabilities). These are not real devices: they only
 * reproduce what each browser reports to the page.
 */
import { vi } from 'vitest';

export interface DeviceProfile {
  ua: string;
  maxTouchPoints: number;
  /** navigator.canShare({ files }) returns true for MP4 files. */
  fileShare: boolean;
  deviceMemory?: number;
}

export const PROFILES = {
  iphoneSafari: {
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
    maxTouchPoints: 5,
    fileShare: true,
  },
  galaxyChrome: {
    ua: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36',
    maxTouchPoints: 5,
    fileShare: true,
    deviceMemory: 8,
  },
  pixelChrome: {
    ua: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36',
    maxTouchPoints: 5,
    fileShare: true,
    deviceMemory: 8,
  },
  samsungInternetNoShare: {
    ua: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36',
    maxTouchPoints: 5,
    fileShare: false,
  },
  lowMemoryAndroid: {
    ua: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36',
    maxTouchPoints: 5,
    fileShare: true,
    deviceMemory: 2,
  },
  desktopChrome: {
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
    maxTouchPoints: 0,
    fileShare: false,
  },
} satisfies Record<string, DeviceProfile>;

function define(key: string, value: unknown) {
  Object.defineProperty(navigator, key, { value, configurable: true, writable: true });
}

/** Applies a profile to the global navigator. Returns the navigator.share mock. */
export function applyDevice(p: DeviceProfile) {
  define('userAgent', p.ua);
  define('maxTouchPoints', p.maxTouchPoints);
  define('deviceMemory', p.deviceMemory);
  const share = vi.fn(async (_data: ShareData) => undefined);
  define('canShare', p.fileShare ? (data: ShareData) => Boolean(data.files?.length) : undefined);
  define('share', p.fileShare ? share : undefined);
  return share;
}
