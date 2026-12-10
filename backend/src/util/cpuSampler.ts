import { readFileSync } from 'node:fs';
import os from 'node:os';

/** CPU time used by a child process, sampled from /proc (Linux only; elsewhere nothing is measured). */
export interface CpuUsage {
  /** User + system CPU seconds consumed by the process (all threads). */
  cpuSec: number;
  /** Highest number of threads observed. */
  maxThreads: number;
}

// Linux reports /proc times in clock ticks; USER_HZ is 100 on every mainstream kernel build (including Railway's).
const CLOCK_TICKS = 100;

/** Parses utime + stime (fields 14 and 15) and num_threads (field 20) from a /proc/<pid>/stat line. */
export function parseProcStat(stat: string): { ticks: number; threads: number } | null {
  // The command name (field 2) is in parentheses and may contain spaces: parse after the last ')'.
  const end = stat.lastIndexOf(')');
  if (end < 0) return null;
  const fields = stat.slice(end + 2).split(' ');
  // fields[0] is field 3 (state), so field N is fields[N - 3].
  const utime = Number(fields[11]);
  const stime = Number(fields[12]);
  const threads = Number(fields[17]);
  if (!Number.isFinite(utime) || !Number.isFinite(stime)) return null;
  return { ticks: utime + stime, threads: Number.isFinite(threads) ? threads : 0 };
}

/**
 * Samples a running process every `intervalMs` until stopped. The last sample before the process exits is used,
 * so very short processes may report slightly less than their true CPU time.
 */
export function sampleProcessCpu(pid: number, intervalMs = 250): { stop(): CpuUsage | undefined } {
  if (process.platform !== 'linux') return { stop: () => undefined };
  let last: { ticks: number; threads: number } | null = null;
  let maxThreads = 0;
  const read = () => {
    try {
      const s = parseProcStat(readFileSync(`/proc/${pid}/stat`, 'utf8'));
      if (s) {
        last = s;
        maxThreads = Math.max(maxThreads, s.threads);
      }
    } catch {
      // The process has exited (or /proc is unavailable): keep the last sample.
    }
  };
  read();
  const timer = setInterval(read, intervalMs);
  timer.unref();
  return {
    stop() {
      clearInterval(timer);
      const s = last as { ticks: number; threads: number } | null;
      return s ? { cpuSec: Math.round((s.ticks / CLOCK_TICKS) * 10) / 10, maxThreads } : undefined;
    },
  };
}

/** CPU resources visible to this container: logical CPUs and the cgroup CPU quota (Linux cgroup v2/v1). */
export function cpuResources(): { cpus: number; quotaCpus?: number; memLimitMb?: number } {
  const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  let quotaCpus: number | undefined;
  let memLimitMb: number | undefined;
  if (process.platform === 'linux') {
    try {
      const [quota, period] = readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim().split(/\s+/);
      if (quota && quota !== 'max' && Number(period) > 0) quotaCpus = Math.round((Number(quota) / Number(period)) * 100) / 100;
    } catch {
      try {
        const quota = Number(readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_quota_us', 'utf8'));
        const period = Number(readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_period_us', 'utf8'));
        if (quota > 0 && period > 0) quotaCpus = Math.round((quota / period) * 100) / 100;
      } catch {
        // No cgroup CPU limit visible.
      }
    }
    try {
      const mem = readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim();
      if (mem !== 'max') memLimitMb = Math.round(Number(mem) / 1024 / 1024);
    } catch {
      // No cgroup memory limit visible.
    }
  }
  return { cpus, ...(quotaCpus ? { quotaCpus } : {}), ...(memLimitMb ? { memLimitMb } : {}) };
}
