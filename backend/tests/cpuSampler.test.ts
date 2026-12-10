import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { reencodeReason } from '../src/jobs/pipeline.js';
import { cpuResources, parseProcStat, sampleProcessCpu } from '../src/util/cpuSampler.js';

describe('CPU diagnostics', () => {
  it('parses utime, stime and thread count from /proc/<pid>/stat (command names may contain spaces and parentheses)', () => {
    const line = '4242 (ffmpeg (x) 1) S 1 4242 4242 0 -1 4194560 3000 0 0 0 1234 56 0 0 20 0 17 0 100 1000000 5000 18446744073709551615';
    expect(parseProcStat(line)).toEqual({ ticks: 1290, threads: 17 });
    expect(parseProcStat('garbage')).toBeNull();
  });

  it('reports nothing off Linux and describes the visible CPU resources', () => {
    const s = sampleProcessCpu(process.pid, 10);
    const usage = s.stop();
    if (process.platform === 'linux') expect(usage).toMatchObject({ cpuSec: expect.any(Number), maxThreads: expect.any(Number) });
    else expect(usage).toBeUndefined();
    expect(cpuResources().cpus).toBeGreaterThan(0);
  });

  it('FFMPEG_THREADS is optional: unset keeps the automatic choice, invalid values are ignored', () => {
    const base = { SESSION_SECRET: 'x'.repeat(40), DATABASE_URL: 'postgresql://u:p@localhost/db' };
    expect(loadConfig(base).ffmpegThreads).toBeUndefined();
    expect(loadConfig({ ...base, FFMPEG_THREADS: '8' }).ffmpegThreads).toBe(8);
    expect(loadConfig({ ...base, FFMPEG_THREADS: '0' }).ffmpegThreads).toBeUndefined();
    expect(loadConfig({ ...base, FFMPEG_THREADS: 'lots' }).ffmpegThreads).toBeUndefined();
  });

  it('re-encode reason names the source codec and the best compatible stream (or none)', () => {
    const src = { videoCodec: 'av1', width: 1080, height: 1920 };
    expect(reencodeReason(src, 'aac', true, false, [{ format_id: 'x', vcodec: 'av01.0.08M' }] as never)).toBe(
      'video av1 1080x1920 not iPhone-compatible (best h264/hevc offered: none)',
    );
  });
});

describe('retention configuration', () => {
  const base = { SESSION_SECRET: 'x'.repeat(40), DATABASE_URL: 'postgresql://u:p@localhost/db' };
  it('is off by default and refuses periods too short for monthly limits', () => {
    expect(loadConfig(base)).toMatchObject({ usageRetentionDays: undefined, auditRetentionDays: undefined });
    expect(loadConfig({ ...base, USAGE_RETENTION_DAYS: '90', AUDIT_RETENTION_DAYS: '365' })).toMatchObject({ usageRetentionDays: 90, auditRetentionDays: 365 });
    expect(() => loadConfig({ ...base, USAGE_RETENTION_DAYS: '7' })).toThrow(/USAGE_RETENTION_DAYS/);
    expect(() => loadConfig({ ...base, AUDIT_RETENTION_DAYS: 'soon' })).toThrow(/AUDIT_RETENTION_DAYS/);
  });
});
