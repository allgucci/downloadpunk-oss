import { afterEach, describe, expect, it, vi } from 'vitest';
import { getInstallState, initInstallPrompt, promptInstall, resetInstallStateForTests } from './install';

function promptEvent(outcome: 'accepted' | 'dismissed') {
  const e = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
  e.prompt = vi.fn(async () => undefined);
  e.userChoice = Promise.resolve({ outcome });
  return e;
}

let cleanup: () => void = () => undefined;
afterEach(() => {
  cleanup();
  resetInstallStateForTests();
});

describe('install prompt (Android)', () => {
  it('captures the prompt without showing a banner and offers it once', async () => {
    cleanup = initInstallPrompt(true);
    expect(getInstallState()).toBe('unavailable');
    const e = promptEvent('accepted');
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true); // suppresses Chrome's automatic mini-infobar
    expect(getInstallState()).toBe('available');
    expect(await promptInstall()).toBe('accepted');
    expect(e.prompt).toHaveBeenCalledTimes(1);
    expect(getInstallState()).toBe('installed');
    expect(await promptInstall()).toBe('unavailable'); // a prompt can only be used once
  });

  it('hides the option again when the user dismisses the dialog', async () => {
    cleanup = initInstallPrompt(true);
    window.dispatchEvent(promptEvent('dismissed'));
    expect(await promptInstall()).toBe('dismissed');
    expect(getInstallState()).toBe('unavailable');
  });

  it('hides the option once the app is installed from the browser menu', () => {
    cleanup = initInstallPrompt(true);
    window.dispatchEvent(promptEvent('accepted'));
    window.dispatchEvent(new Event('appinstalled'));
    expect(getInstallState()).toBe('installed');
    window.dispatchEvent(promptEvent('accepted'));
    expect(getInstallState()).toBe('installed');
  });

  it('leaves the browser behaviour untouched when disabled (iPhone, desktop)', () => {
    cleanup = initInstallPrompt(false);
    const e = promptEvent('accepted');
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(getInstallState()).toBe('unavailable');
  });
});
