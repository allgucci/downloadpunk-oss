import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobView } from '../lib/api';
import { detectPlatform } from '../lib/platform';
import { DEFAULT_PREFS, type Prefs } from '../lib/storage';
import { byText, click, flush, render } from '../test/dom';
import { PROFILES, applyDevice, type DeviceProfile } from '../test/devices';
import { JobPanel } from './JobPanel';

const MB = 1024 * 1024;
const FALLBACK = 'Download to this phone instead';

function readyJob(sizeBytes: number): JobView {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    status: 'ready',
    platform: 'tiktok',
    sourceUrl: 'https://www.tiktok.com/@nasa/video/7600000000000000002',
    createdAt: 0,
    updatedAt: 0,
    progress: {},
    title: 'Clip',
    result: {
      fileName: 'DownloadPunk_tiktok_7600000000000000002.mp4',
      sizeBytes,
      width: 1080,
      height: 1920,
      fps: 30,
      durationSec: 12,
      videoCodec: 'hevc',
      audioCodec: 'aac',
      watermark: 'clean-source',
      reencoded: { video: false, audio: false },
      audioStatus: 'present',
    },
    downloadUrl: '/api/jobs/11111111-1111-4111-8111-111111111111/file?dt=tok',
    previewUrl: '/api/jobs/11111111-1111-4111-8111-111111111111/file?dt=tok&disposition=inline',
  };
}

/** Records link activations (and stops jsdom from attempting navigation). */
const navigations: { href: string; prevented: boolean; download: string }[] = [];
function onDocClick(e: MouseEvent) {
  const a = (e.target as Element).closest?.('a');
  if (!a) return;
  navigations.push({ href: a.getAttribute('href') ?? '', prevented: e.defaultPrevented, download: a.download });
  e.preventDefault();
}

let fetchMock: ReturnType<typeof vi.fn>;
let fetchStatus = 200;

beforeEach(() => {
  navigations.length = 0;
  fetchStatus = 200;
  fetchMock = vi.fn(async () => (fetchStatus === 200 ? new Response(new Uint8Array(2048), { headers: { 'content-length': '2048' } }) : new Response('nope', { status: fetchStatus })));
  vi.stubGlobal('fetch', fetchMock);
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:local/1'), revokeObjectURL: vi.fn() });
  document.addEventListener('click', onDocClick);
});
afterEach(() => {
  document.removeEventListener('click', onDocClick);
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function show(profile: DeviceProfile, sizeBytes: number, prefs: Partial<Prefs> = {}) {
  const share = applyDevice(profile);
  const job = readyJob(sizeBytes);
  const ui = await render(
    <JobPanel state={{ job, input: detectPlatform(job.sourceUrl)!, submitting: false }} prefs={{ ...DEFAULT_PREFS, ...prefs }} onRetry={() => undefined} onNew={() => undefined} />,
  );
  await flush();
  const c = ui.container;
  return {
    share,
    c,
    saveButtons: () => [...c.querySelectorAll('button, a')].filter((e) => /Save Video/.test(e.textContent ?? '')),
    saveButton: () => byText(c, 'button, a', /Save Video/)!,
    fallback: () => byText<HTMLAnchorElement>(c, 'a', FALLBACK),
    text: () => c.textContent ?? '',
  };
}

describe('Save Video on iPhone (simulated Safari / installed PWA profile)', () => {
  it('pre-loads small videos once and opens the native share sheet with the MP4 file in one tap', async () => {
    const ui = await show(PROFILES.iphoneSafari, 2048);
    expect(ui.saveButtons()).toHaveLength(1);
    expect(ui.saveButton().tagName).toBe('BUTTON');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await click(ui.saveButton());
    expect(ui.share).toHaveBeenCalledTimes(1);
    const data = ui.share.mock.calls[0]![0];
    expect(data.title).toBe('Clip');
    expect(data.files![0]!.type).toBe('video/mp4');
    expect(data.files![0]!.name).toBe('DownloadPunk_tiktok_7600000000000000002.mp4');
    expect(ui.text()).toContain('Share sheet completed. If you picked “Save Video”, it is in Photos.');
    expect(ui.text()).toContain('Save to Photos, Files or share with another app.');
    expect(fetchMock).toHaveBeenCalledTimes(1); // no second download
    expect(navigations).toHaveLength(0); // never a link to the API (no external browser window)
  });

  it('never shows the Android download fallback, even after cancelling the share sheet', async () => {
    const ui = await show(PROFILES.iphoneSafari, 2048);
    ui.share.mockRejectedValueOnce(Object.assign(new Error('cancel'), { name: 'AbortError' }));
    await click(ui.saveButton());
    expect(ui.fallback()).toBeUndefined();
    expect(navigations).toHaveLength(0);
  });

  it('keeps large-file handling: no automatic load, one tap to load, one tap to share', async () => {
    const ui = await show(PROFILES.iphoneSafari, 400 * MB);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ui.fallback()).toBeUndefined();
    await click(ui.saveButton());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(ui.text()).toContain('Video ready - tap Save Video to open the share sheet.');
    await click(ui.saveButton());
    expect(ui.share).toHaveBeenCalledTimes(1);
  });

  it('never auto-downloads, even with the auto-download preference on', async () => {
    await show(PROFILES.iphoneSafari, 2048, { autoDownload: true });
    expect(navigations).toHaveLength(0);
  });
});

describe('Save Video on Android with file sharing (simulated Galaxy / Pixel Chrome)', () => {
  it.each([
    ['Galaxy Chrome', PROFILES.galaxyChrome],
    ['Pixel Chrome', PROFILES.pixelChrome],
  ])('%s: one Save Video button that shares the actual MP4 file', async (_n, profile) => {
    const ui = await show(profile, 2048);
    expect(ui.saveButtons()).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(ui.fallback()).toBeUndefined(); // nothing extra until the share sheet has been tried
    await click(ui.saveButton());
    expect(ui.share.mock.calls[0]![0].files![0]).toBeInstanceOf(File);
    expect(ui.text()).toContain('Android does not report which app received the video.');
    expect(ui.text()).not.toMatch(/it is in Photos/);
    expect(navigations).toHaveLength(0);
  });

  it('offers a contextual download after the share sheet, saving the pre-loaded copy without re-downloading', async () => {
    const ui = await show(PROFILES.galaxyChrome, 2048);
    ui.share.mockRejectedValueOnce(Object.assign(new Error('cancel'), { name: 'AbortError' }));
    await click(ui.saveButton());
    expect(ui.fallback()).toBeDefined();
    await click(ui.fallback());
    // Two object URLs - the preview player and the local save - both from the same in-memory file (no network).
    const urlCalls = (URL.createObjectURL as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(urlCalls).toHaveLength(2);
    expect(urlCalls[0]![0]).toBe(urlCalls[1]![0]);
    // The local blob link is activated inside the tap handler; the API link itself is not followed.
    expect(navigations).toEqual([
      { href: 'blob:local/1', prevented: false, download: 'DownloadPunk_tiktok_7600000000000000002.mp4' },
      { href: '/api/jobs/11111111-1111-4111-8111-111111111111/file?dt=tok&purpose=download', prevented: true, download: 'DownloadPunk_tiktok_7600000000000000002.mp4' },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(ui.text()).toMatch(/Download started\..*Downloads/);
  });

  it('large videos are not loaded into memory; the download fallback streams them through the download manager', async () => {
    const ui = await show(PROFILES.galaxyChrome, 400 * MB);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ui.fallback()).toBeDefined();
    await click(ui.fallback());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(navigations).toEqual([{ href: '/api/jobs/11111111-1111-4111-8111-111111111111/file?dt=tok&purpose=download', prevented: false, download: 'DownloadPunk_tiktok_7600000000000000002.mp4' }]);
  });

  it('pre-loading disabled: Save Video still works (load, then share)', async () => {
    const ui = await show(PROFILES.pixelChrome, 2048, { prepareShare: false });
    expect(fetchMock).not.toHaveBeenCalled();
    await click(ui.saveButton());
    expect(ui.text()).toContain('Video ready - tap Save Video to open the share sheet.');
    await click(ui.saveButton());
    expect(ui.share).toHaveBeenCalledTimes(1);
  });

  it('failed pre-loading leaves a retry and a working download', async () => {
    fetchStatus = 500;
    const ui = await show(PROFILES.galaxyChrome, 2048);
    expect(ui.text()).toContain('Retry Save Video');
    expect(ui.text()).toContain('Download failed (500).');
    expect(ui.fallback()).toBeDefined();
    fetchStatus = 200;
    await click(ui.saveButton());
    expect(ui.text()).toContain('Video ready');
  });

  it('low-memory phones do not pre-load mid-sized videos automatically', async () => {
    const ui = await show(PROFILES.lowMemoryAndroid, 100 * MB);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ui.fallback()).toBeDefined();
  });

  it('never auto-downloads in share-sheet mode', async () => {
    await show(PROFILES.galaxyChrome, 2048, { autoDownload: true });
    expect(navigations).toHaveLength(0);
  });
});

describe('Save Video on Android without file sharing (simulated Samsung Internet profile)', () => {
  it('Save Video downloads the MP4 directly and explains where to find it', async () => {
    const ui = await show(PROFILES.samsungInternetNoShare, 2048, { autoDownload: false });
    expect(ui.saveButtons()).toHaveLength(1);
    expect(ui.saveButton().tagName).toBe('A');
    expect(fetchMock).not.toHaveBeenCalled();
    await click(ui.saveButton());
    expect(navigations).toEqual([{ href: '/api/jobs/11111111-1111-4111-8111-111111111111/file?dt=tok&purpose=download', prevented: false, download: 'DownloadPunk_tiktok_7600000000000000002.mp4' }]);
    expect(ui.text()).toMatch(/Download started\..*My Files › Downloads/);
    expect(ui.fallback()).toBeUndefined();
  });

  it('respects the auto-download preference (one download, no duplicate)', async () => {
    const ui = await show(PROFILES.samsungInternetNoShare, 2048, { autoDownload: true });
    expect(navigations).toHaveLength(1);
    expect(ui.text()).toMatch(/Download started/);
  });
});

describe('Save Video on desktop (simulated Chrome)', () => {
  it('auto-downloads once when enabled, with no Android notes', async () => {
    const ui = await show(PROFILES.desktopChrome, 2048, { autoDownload: true });
    expect(navigations).toHaveLength(1);
    expect(ui.saveButton().tagName).toBe('A');
    expect(ui.text()).not.toMatch(/Download started|share sheet/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('manual download only when auto-download is off', async () => {
    const ui = await show(PROFILES.desktopChrome, 2048, { autoDownload: false });
    expect(navigations).toHaveLength(0);
    await click(ui.saveButton());
    expect(navigations).toHaveLength(1);
    expect(ui.text()).not.toMatch(/Download started/);
  });
});

describe('new platforms and errors', () => {
  const failed = (code: string, message: string): JobView => ({ ...readyJob(1), status: 'failed', result: undefined, downloadUrl: undefined, error: { code, message } });

  it('shows "Video too long" with the server message including the real length', async () => {
    applyDevice(PROFILES.iphoneSafari);
    const msg = 'DownloadPunk currently supports videos up to 5 minutes long. Video length: 12:34. Maximum supported length: 5:00.';
    const job = { ...failed('VIDEO_TOO_LONG', msg), platform: 'x' as const };
    const ui = await render(<JobPanel state={{ job, submitting: false }} prefs={DEFAULT_PREFS} onRetry={() => undefined} onNew={() => undefined} />);
    expect(ui.container.textContent).toContain('Video too long');
    expect(ui.container.textContent).toContain(msg);
    expect(ui.container.textContent).toContain('ERR::VIDEO_TOO_LONG');
  });

  it.each([
    ['LIVE_UNSUPPORTED', 'Live video not supported'],
    ['DURATION_UNKNOWN', 'Video length unknown'],
    ['PLATFORM_BLOCKED', 'Could not get this video'],
  ])('%s -> %s', async (code, title) => {
    applyDevice(PROFILES.galaxyChrome);
    const ui = await render(<JobPanel state={{ job: failed(code, 'x'), submitting: false }} prefs={DEFAULT_PREFS} onRetry={() => undefined} onNew={() => undefined} />);
    expect(ui.container.textContent).toContain(title);
  });

  it('labels untitled X results and explains multi-video X posts', async () => {
    applyDevice(PROFILES.iphoneSafari);
    const untitled = { ...readyJob(2048), platform: 'x' as const, title: undefined };
    const ui = await render(<JobPanel state={{ job: untitled, submitting: false }} prefs={DEFAULT_PREFS} onRetry={() => undefined} onNew={() => undefined} />);
    expect(ui.container.textContent).toContain('X video');
    await ui.unmount();
    const x = { ...readyJob(2048), platform: 'x' as const, result: { ...readyJob(2048).result!, item: { index: 1, count: 2 } } };
    const ui2 = await render(<JobPanel state={{ job: x, submitting: false }} prefs={DEFAULT_PREFS} onRetry={() => undefined} onNew={() => undefined} />);
    expect(ui2.container.textContent).toContain('This post has 2 videos; video 1 was saved.');
  });
});

describe('one transfer per video: the preview reuses the file loaded for Save Video', () => {
  const videoSrc = (c: HTMLElement) => c.querySelector('video')?.getAttribute('src') ?? null;
  const fileRequests = () => fetchMock.mock.calls.map((call) => String(call[0]));

  it.each([
    ['iPhone Safari', PROFILES.iphoneSafari],
    ['Galaxy Chrome', PROFILES.galaxyChrome],
  ])('%s: small video is downloaded once and the preview plays the in-memory copy', async (_n, profile) => {
    const ui = await show(profile, 2048);
    expect(fileRequests()).toHaveLength(1);
    expect(fileRequests()[0]).toContain('purpose=share-preload');
    expect(videoSrc(ui.c)).toBe('blob:local/1');
    expect(ui.c.innerHTML).not.toContain('disposition=inline'); // the streaming preview is never requested
    await click(ui.saveButton());
    expect(ui.share).toHaveBeenCalledTimes(1);
    expect(fileRequests()).toHaveLength(1);
  });

  it('shows a loading placeholder (no streaming request) while the file is being loaded', async () => {
    fetchMock.mockImplementation(() => new Promise(() => undefined));
    const ui = await show(PROFILES.iphoneSafari, 2048);
    expect(ui.c.querySelector('video')).toBeNull();
    expect(ui.c.querySelector('[role=status]')?.textContent).toContain('Loading video');
    expect(fileRequests()).toHaveLength(1);
  });

  it('falls back to the streaming preview when loading into memory fails', async () => {
    fetchStatus = 500;
    const ui = await show(PROFILES.iphoneSafari, 2048);
    expect(videoSrc(ui.c)).toContain('disposition=inline');
    expect(ui.saveButton().textContent).toContain('Retry Save Video');
  });

  it('large videos keep the streaming preview (nothing loaded into memory automatically), then reuse the copy loaded by Save Video', async () => {
    const ui = await show(PROFILES.iphoneSafari, 400 * MB);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(videoSrc(ui.c)).toContain('disposition=inline');
    await click(ui.saveButton());
    expect(fileRequests()).toHaveLength(1);
    expect(videoSrc(ui.c)).toBe('blob:local/1');
  });

  it('a streaming preview the user already started is not swapped mid-view', async () => {
    const ui = await show(PROFILES.iphoneSafari, 400 * MB);
    const video = ui.c.querySelector('video')!;
    video.dispatchEvent(new Event('play'));
    await flush();
    await click(ui.saveButton());
    expect(videoSrc(ui.c)).toContain('disposition=inline');
  });

  it('desktop keeps the streaming preview and direct download link (no in-memory copy)', async () => {
    const ui = await show(PROFILES.desktopChrome, 2048, { autoDownload: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(videoSrc(ui.c)).toContain('disposition=inline');
  });

  it('revokes the object URL when the result is closed', async () => {
    applyDevice(PROFILES.iphoneSafari);
    const job = readyJob(2048);
    const { render: r } = await import('../test/dom');
    const ui = await r(<JobPanel state={{ job, input: detectPlatform(job.sourceUrl)!, submitting: false }} prefs={DEFAULT_PREFS} onRetry={() => undefined} onNew={() => undefined} />);
    await flush();
    expect(ui.container.querySelector('video')?.getAttribute('src')).toBe('blob:local/1');
    await ui.unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local/1');
  });

  it('a status refresh with a fresh download token does not reload the streaming preview', async () => {
    const profile = PROFILES.desktopChrome;
    applyDevice(profile);
    const exp = Math.floor(Date.now() / 1000) + 20 * 60;
    const withToken = (t: number) => {
      const j = readyJob(2048);
      return { ...j, previewUrl: `/api/jobs/${j.id}/file?dt=${t}.s.sig&disposition=inline`, downloadUrl: `/api/jobs/${j.id}/file?dt=${t}.s.sig` };
    };
    const { render: r } = await import('../test/dom');
    const props = (job: JobView) => ({ state: { job, input: detectPlatform(job.sourceUrl)!, submitting: false }, prefs: { ...DEFAULT_PREFS, autoDownload: false }, onRetry: () => undefined, onNew: () => undefined });
    const ui = await r(<JobPanel {...props(withToken(exp))} />);
    const first = ui.container.querySelector('video')!.getAttribute('src');
    await ui.rerender(<JobPanel {...props(withToken(exp + 240))} />);
    await flush();
    expect(ui.container.querySelector('video')!.getAttribute('src')).toBe(first);
    await ui.unmount();
    // A token about to expire is replaced by the next refresh.
    const soon = Math.floor(Date.now() / 1000) + 30;
    const ui2 = await r(<JobPanel {...props(withToken(soon))} />);
    expect(ui2.container.querySelector('video')!.getAttribute('src')).toContain(`dt=${soon}.`);
    await ui2.rerender(<JobPanel {...props(withToken(exp + 480))} />);
    await flush();
    expect(ui2.container.querySelector('video')!.getAttribute('src')).toContain(`dt=${exp + 480}.`);
    await ui2.unmount();
  });
});
