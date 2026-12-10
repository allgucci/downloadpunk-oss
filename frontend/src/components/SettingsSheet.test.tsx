import { afterEach, describe, expect, it, vi } from 'vitest';
import { initInstallPrompt, resetInstallStateForTests } from '../lib/install';
import { DEFAULT_PREFS } from '../lib/storage';
import { byText, click, render } from '../test/dom';
import { PROFILES, applyDevice, type DeviceProfile } from '../test/devices';
import { SettingsSheet } from './SettingsSheet';

let cleanup: () => void = () => undefined;
afterEach(() => {
  cleanup();
  resetInstallStateForTests();
  Object.defineProperty(window, 'matchMedia', { value: undefined, configurable: true });
  document.body.innerHTML = '';
});

async function open(profile: DeviceProfile) {
  applyDevice(profile);
  const ui = await render(
    <SettingsSheet open prefs={DEFAULT_PREFS} onChange={() => undefined} onClearHistory={() => undefined} onLogout={() => undefined} onClose={() => undefined} />,
  );
  return ui.container;
}

const standalone = () =>
  Object.defineProperty(window, 'matchMedia', { value: (q: string) => ({ matches: q === '(display-mode: standalone)' }), configurable: true });

describe('settings per device (simulated profiles)', () => {
  it('iPhone: unchanged - share-sheet settings only, no auto-download and no install section', async () => {
    const c = await open(PROFILES.iphoneSafari);
    expect(c.textContent).not.toContain('Auto-download');
    expect(c.textContent).toContain('Instant share sheet');
    expect(c.textContent).toContain('Pre-load limit');
    expect(c.textContent).not.toMatch(/Install app/);
  });

  it('desktop: auto-download stays available, no install section', async () => {
    const c = await open(PROFILES.desktopChrome);
    expect(c.textContent).toContain('Auto-download');
    expect(c.textContent).not.toMatch(/Install app/);
  });

  it('Android Chrome with file sharing: no ineffective auto-download toggle, manual install steps', async () => {
    const c = await open(PROFILES.galaxyChrome);
    expect(c.textContent).not.toContain('Auto-download');
    expect(c.textContent).toContain('Instant share sheet');
    expect(c.textContent).toMatch(/Chrome, tap the menu \(⋮\), then Install app or Add to Home screen/);
  });

  it('Samsung Internet without file sharing: auto-download available, Samsung menu names', async () => {
    const c = await open(PROFILES.samsungInternetNoShare);
    expect(c.textContent).toContain('Auto-download');
    expect(c.textContent).toMatch(/Add page to › Home screen/);
  });

  it('shows a discreet Install app button only when the browser offers installation', async () => {
    applyDevice(PROFILES.pixelChrome);
    cleanup = initInstallPrompt(true);
    const prompt = vi.fn(async () => undefined);
    window.dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome: 'accepted' }) }));
    const c = await open(PROFILES.pixelChrome);
    const button = byText(c, 'button', 'Install app');
    expect(button).toBeDefined();
    await click(button);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(byText(c, 'button', 'Install app')).toBeUndefined();
  });

  it('installed Android app: no install option, mode shows Installed app', async () => {
    standalone();
    const c = await open(PROFILES.galaxyChrome);
    expect(c.textContent).not.toMatch(/Install app/);
    expect(c.textContent).toContain('Installed app');
  });
});
