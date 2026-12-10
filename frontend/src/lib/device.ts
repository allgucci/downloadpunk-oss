/** iPhone/iPod/iPad, including iPadOS which reports a desktop Safari user agent. */
export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  return /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
}

type UaDataNavigator = Navigator & { userAgentData?: { platform?: string } };

/** Android phones/tablets: Chrome, Samsung Internet, Firefox and other Android browsers. */
export function isAndroid(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android/i.test(navigator.userAgent) || (navigator as UaDataNavigator).userAgentData?.platform === 'Android';
}

/** Samsung Internet (used only to show the right menu names in instructions, never to pick features). */
export function isSamsungInternet(): boolean {
  return typeof navigator !== 'undefined' && /SamsungBrowser/i.test(navigator.userAgent);
}

/** Running as an installed home-screen app. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches === true;
}

/** Whether the Web Share API can share video files (iOS 15+ Safari, Android Chrome / Samsung Internet). */
export function canShareVideoFiles(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.canShare !== 'function' || typeof File === 'undefined') return false;
  try {
    return navigator.canShare({ files: [new File([new Uint8Array(1)], 'probe.mp4', { type: 'video/mp4' })] });
  } catch {
    return false;
  }
}

/**
 * How "Save Video" works on this device:
 *  - 'share': phones that can share video files open the native share sheet with the actual MP4.
 *  - 'download': everything else (desktop, phones without file sharing) downloads the MP4 directly.
 */
export function saveMethod(): 'share' | 'download' {
  return (isIOS() || isAndroid()) && canShareVideoFiles() ? 'share' : 'download';
}

/** Below this much device RAM (Chrome's navigator.deviceMemory, in GB) pre-loading is capped. */
const LOW_MEMORY_GB = 2;
export const LOW_MEMORY_PRELOAD_BYTES = 50 * 1024 * 1024;

type MemoryHints = { deviceMemory?: number; connection?: { saveData?: boolean } };

/**
 * The largest video that is loaded into memory automatically, or null for none. Never above the user's limit;
 * lower on low-memory phones, and off when the user has asked the browser to save data. Browsers without these
 * hints (Safari) always get the user's limit unchanged.
 */
export function autoPreloadLimit(userLimitBytes: number, hints: MemoryHints = typeof navigator === 'undefined' ? {} : (navigator as MemoryHints)): number | null {
  if (hints.connection?.saveData === true) return null;
  if (typeof hints.deviceMemory === 'number' && hints.deviceMemory <= LOW_MEMORY_GB) return Math.min(userLimitBytes, LOW_MEMORY_PRELOAD_BYTES);
  return userLimitBytes;
}
