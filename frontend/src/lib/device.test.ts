import { afterEach, describe, expect, it } from 'vitest';
import { PROFILES, applyDevice } from '../test/devices';
import { autoPreloadLimit, canShareVideoFiles, isAndroid, isIOS, isSamsungInternet, LOW_MEMORY_PRELOAD_BYTES, saveMethod } from './device';

const MB = 1024 * 1024;

afterEach(() => applyDevice(PROFILES.desktopChrome));

describe('device and capability detection (simulated profiles)', () => {
  it.each([
    ['iPhone Safari', PROFILES.iphoneSafari, { ios: true, android: false, samsung: false, save: 'share' }],
    ['Galaxy Chrome', PROFILES.galaxyChrome, { ios: false, android: true, samsung: false, save: 'share' }],
    ['Pixel Chrome', PROFILES.pixelChrome, { ios: false, android: true, samsung: false, save: 'share' }],
    ['Samsung Internet without file sharing', PROFILES.samsungInternetNoShare, { ios: false, android: true, samsung: true, save: 'download' }],
    ['Desktop Chrome', PROFILES.desktopChrome, { ios: false, android: false, samsung: false, save: 'download' }],
  ] as const)('%s', (_name, profile, expected) => {
    applyDevice(profile);
    expect({ ios: isIOS(), android: isAndroid(), samsung: isSamsungInternet(), save: saveMethod() }).toEqual(expected);
  });

  it('treats iPadOS (desktop Safari UA with touch) as iOS, never as Android', () => {
    applyDevice({ ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15', maxTouchPoints: 5, fileShare: true });
    expect(isIOS()).toBe(true);
    expect(isAndroid()).toBe(false);
  });

  it('detects Android from client hints when Chrome shows the desktop site (tablets)', () => {
    applyDevice(PROFILES.desktopChrome);
    Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'Android' }, configurable: true });
    expect(isAndroid()).toBe(true);
    Object.defineProperty(navigator, 'userAgentData', { value: undefined, configurable: true });
  });

  it('uses canShare() rather than the device type to decide on file sharing', () => {
    applyDevice(PROFILES.galaxyChrome);
    expect(canShareVideoFiles()).toBe(true);
    Object.defineProperty(navigator, 'canShare', { value: () => false, configurable: true });
    expect(canShareVideoFiles()).toBe(false);
    expect(saveMethod()).toBe('download');
    Object.defineProperty(navigator, 'canShare', {
      value: () => {
        throw new TypeError('boom');
      },
      configurable: true,
    });
    expect(canShareVideoFiles()).toBe(false);
  });
});

describe('automatic pre-load limit', () => {
  it('keeps the user limit when the browser gives no memory hints (iOS Safari)', () => {
    expect(autoPreloadLimit(150 * MB, {})).toBe(150 * MB);
  });
  it('caps pre-loading on low-memory phones but never raises the user limit', () => {
    expect(autoPreloadLimit(150 * MB, { deviceMemory: 2 })).toBe(LOW_MEMORY_PRELOAD_BYTES);
    expect(autoPreloadLimit(20 * MB, { deviceMemory: 1 })).toBe(20 * MB);
    expect(autoPreloadLimit(400 * MB, { deviceMemory: 8 })).toBe(400 * MB);
  });
  it('turns automatic pre-loading off in data-saver mode', () => {
    expect(autoPreloadLimit(150 * MB, { connection: { saveData: true } })).toBeNull();
  });
});
