import { describe, expect, it, vi } from 'vitest';
import { androidDownloadNote, downloadFile, shareOutcomeNote } from './save';

describe('save messages', () => {
  it('keeps the existing iPhone wording', () => {
    expect(shareOutcomeNote('ios', 'shared')).toBe('Share sheet completed. If you picked “Save Video”, it is in Photos.');
    expect(shareOutcomeNote('ios', 'retry')).toBe('iOS needs one more tap - press Save Video again.');
    expect(shareOutcomeNote('ios', 'cancelled')).toBeNull();
    expect(shareOutcomeNote('ios', 'error')).toBeNull();
  });

  it('never claims an Android share saved the video to Gallery or Google Photos', () => {
    const note = shareOutcomeNote('android', 'shared')!;
    expect(note).toMatch(/does not report/);
    expect(note).not.toMatch(/Gallery|Photos|saved/i);
    expect(shareOutcomeNote('android', 'retry')).toMatch(/Android needs one more tap/);
  });

  it('says a download started (not finished) and where to find it', () => {
    expect(androidDownloadNote(true)).toMatch(/^Download started\..*My Files › Downloads/);
    expect(androidDownloadNote(false)).toMatch(/^Download started\..*Downloads/);
    for (const n of [androidDownloadNote(true), androidDownloadNote(false)]) expect(n).not.toMatch(/saved|complete/i);
  });
});

describe('downloadFile', () => {
  it('saves an in-memory file through a temporary blob link and releases it', () => {
    vi.useFakeTimers();
    const create = vi.fn(() => 'blob:local/1');
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    const clicks: HTMLAnchorElement[] = [];
    const onClick = (e: MouseEvent) => {
      clicks.push(e.target as HTMLAnchorElement);
      e.preventDefault();
    };
    document.addEventListener('click', onClick);
    const file = new File([new Uint8Array(8)], 'x.mp4', { type: 'video/mp4' });
    downloadFile(file, 'DownloadPunk_tiktok_1.mp4');
    expect(create).toHaveBeenCalledWith(file);
    expect(clicks[0]!.download).toBe('DownloadPunk_tiktok_1.mp4');
    expect(clicks[0]!.getAttribute('href')).toBe('blob:local/1');
    expect(document.querySelector('a[download]')).toBeNull(); // the link is removed again
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(revoke).toHaveBeenCalledWith('blob:local/1');
    document.removeEventListener('click', onClick);
    vi.useRealTimers();
  });
});
