import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { byText, click, flush, render } from '../test/dom';
import { PROFILES, applyDevice, type DeviceProfile } from '../test/devices';
import { PasteCard } from './PasteCard';

const LINK = 'https://vm.tiktok.com/ZMabc123/';

afterEach(() => {
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  document.body.innerHTML = '';
});

async function mount(profile: DeviceProfile, clipboard: { readText?: () => Promise<string> } | undefined) {
  applyDevice(profile);
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
  const onSubmit = vi.fn(() => true);
  const ui = await render(<PasteCard busy={false} onSubmit={onSubmit} />);
  const input = ui.container.querySelector('input')!;
  const pasteGo = byText(ui.container, 'button', 'Paste')!;
  return { ...ui, onSubmit, input, pasteGo };
}

const denied = () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));

describe.each([
  ['iPhone Safari', PROFILES.iphoneSafari],
  ['Galaxy Chrome', PROFILES.galaxyChrome],
  ['Pixel Chrome', PROFILES.pixelChrome],
  ['Samsung Internet', PROFILES.samsungInternetNoShare],
])('Paste & go on %s (simulated)', (_name, profile) => {
  it('permission granted: reads the clipboard and starts once', async () => {
    const ui = await mount(profile, { readText: async () => `Watch this ${LINK}` });
    await click(ui.pasteGo);
    expect(ui.onSubmit).toHaveBeenCalledTimes(1);
    expect(ui.onSubmit).toHaveBeenCalledWith(`Watch this ${LINK}`, { force: true });
  });

  it('permission denied: explains how to paste manually and stays usable', async () => {
    const ui = await mount(profile, { readText: denied });
    await click(ui.pasteGo);
    expect(ui.onSubmit).not.toHaveBeenCalled();
    expect(ui.container.textContent).toContain('Clipboard access was blocked. Long-press the box and choose Paste.');
    expect(document.activeElement).toBe(ui.input);
  });
});

describe('clipboard fallbacks', () => {
  it('browsers without a clipboard read API get a manual-paste hint instead of an error', async () => {
    const ui = await mount(PROFILES.samsungInternetNoShare, undefined);
    await click(ui.pasteGo);
    expect(ui.container.textContent).toContain('This browser cannot read the clipboard. Long-press the box and choose Paste.');
    expect(ui.onSubmit).not.toHaveBeenCalled();
  });

  it('a manual paste into the box detects the platform and submits immediately', async () => {
    const ui = await mount(PROFILES.galaxyChrome, undefined);
    const paste = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: { getData: () => string } };
    paste.clipboardData = { getData: () => LINK };
    await act(async () => ui.input.dispatchEvent(paste));
    expect(ui.onSubmit).toHaveBeenCalledWith(LINK, { force: false });
  });

  it('typed (or keyboard-suggested) links start automatically after a short pause', async () => {
    vi.useFakeTimers();
    const ui = await mount(PROFILES.pixelChrome, undefined);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(ui.input, 'https://www.instagram.com/reel/DaBcDeFgHiJ/');
      ui.input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(ui.container.textContent).toContain('Instagram link detected');
    await act(async () => vi.advanceTimersByTime(500));
    vi.useRealTimers();
    await flush();
    expect(ui.onSubmit).toHaveBeenCalledTimes(1);
  });

  it('non-video text is rejected with a hint', async () => {
    const ui = await mount(PROFILES.galaxyChrome, { readText: async () => 'hello' });
    await click(ui.pasteGo);
    expect(ui.onSubmit).not.toHaveBeenCalled();
    expect(ui.container.textContent).toContain('That is not a supported video link (TikTok, Instagram, Facebook or X).');
  });
});

describe('supported platforms', () => {
  it('shows the four platforms and highlights the detected one', async () => {
    const ui = await mount(PROFILES.galaxyChrome, undefined);
    const icons = [...ui.container.querySelectorAll('[aria-label="Supported platforms"] > span')].map((e) => e.getAttribute('aria-label'));
    expect(icons).toEqual(['TikTok', 'Instagram', 'Facebook', 'X']);
    expect(ui.input.placeholder).toBe('Paste a video link…');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(ui.input, 'https://x.com/NASA/status/1349365911120195585');
      ui.input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(ui.container.textContent).toContain('X link detected');
    expect(ui.container.querySelector('[aria-label="X"]')!.className).toContain('text-magenta');
    expect(ui.container.querySelector('[aria-label="TikTok"]')!.className).not.toContain('text-magenta');
  });
});
