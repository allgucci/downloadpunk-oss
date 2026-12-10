import { describe, expect, it } from 'vitest';
import { audioNote, codecLabel, formatBytes, formatDuration, formatFps, qualityLabel } from './format';

describe('formatting', () => {
  it('bytes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1672006)).toBe('1.6 MB');
    expect(formatBytes(1.5 * 1024 ** 3)).toBe('1.5 GB');
    expect(formatBytes(undefined)).toBe('—');
  });
  it('duration', () => {
    expect(formatDuration(25.4)).toBe('0:25');
    expect(formatDuration(3725)).toBe('1:02:05');
  });
  it('quality uses the short side (vertical video)', () => {
    expect(qualityLabel(1080, 1920)).toBe('1080p');
    expect(qualityLabel(720, 1280)).toBe('720p');
    expect(qualityLabel(3840, 2160)).toBe('4K');
    expect(qualityLabel(540, 960)).toBe('540p');
  });
  it('codecs and fps', () => {
    expect(codecLabel('hevc')).toBe('HEVC');
    expect(codecLabel('h264')).toBe('H.264');
    expect(formatFps(29.97)).toBe('29.97');
    expect(formatFps(30)).toBe('30');
  });
});

describe('audio notes', () => {
  const base = { width: 720, height: 1280 };
  it('says nothing when the file has audio', () => {
    expect(audioNote({ ...base, audioCodec: 'aac', audioStatus: 'present' }, 'Instagram')).toBeNull();
  });
  it('never calls an unretrievable Instagram soundtrack silent', () => {
    const note = audioNote({ ...base, audioStatus: 'unavailable' }, 'Instagram')!;
    expect(note).toMatch(/^Audio could not be retrieved from Instagram\. This download contains video only\./);
    expect(note).not.toMatch(/has no audio track/);
  });
  it('distinguishes download and merge failures', () => {
    expect(audioNote({ ...base, audioStatus: 'retrieval-failed' }, 'Instagram')).toMatch(/could not be downloaded/);
    expect(audioNote({ ...base, audioStatus: 'merge-failed' }, 'Facebook')).toMatch(/could not be added/);
  });
  it('keeps the silent-video message only when the platform reported no audio (or for older results)', () => {
    expect(audioNote({ ...base, audioStatus: 'none' }, 'TikTok')).toBe('This video has no audio track.');
    expect(audioNote({ ...base }, 'TikTok')).toBe('This video has no audio track.');
  });
  it('reports the actual resolution when a lower-resolution stream with sound was used', () => {
    expect(audioNote({ width: 540, height: 960, audioCodec: 'aac', audioStatus: 'present', audioFallback: true }, 'Instagram')).toMatch(/540×960 stream that includes the original sound/);
  });
});
