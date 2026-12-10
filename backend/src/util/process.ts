import { spawn } from 'node:child_process';

export interface RunOptions {
  cwd?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Maximum bytes of stdout kept in memory (stderr is capped separately). */
  maxStdoutBytes?: number;
  maxStderrBytes?: number;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
  env?: NodeJS.ProcessEnv;
  /** Called once the child process has started (used to sample its CPU usage). */
  onSpawn?: (pid: number) => void;
}

export interface RunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  stdoutTruncated: boolean;
}

/**
 * Runs an executable WITHOUT a shell. Arguments are passed as an argv array, so user input can never be
 * interpreted as shell syntax. The process is killed on timeout or abort, and captured output is bounded.
 */
export function runProcess(command: string, args: readonly string[], opts: RunOptions): Promise<RunResult> {
  const maxOut = opts.maxStdoutBytes ?? 32 * 1024 * 1024;
  const maxErr = opts.maxStderrBytes ?? 256 * 1024;

  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      resolve({ code: null, signal: null, stdout: '', stderr: '', timedOut: false, aborted: true, stdoutTruncated: false });
      return;
    }

    const child = spawn(command, args, {
      cwd: opts.cwd,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: opts.env ?? process.env,
    });

    if (child.pid !== undefined) opts.onSpawn?.(child.pid);

    const outChunks: Buffer[] = [];
    let outBytes = 0;
    let stdoutTruncated = false;
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let outLineBuf = '';
    let errLineBuf = '';

    const kill = () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGTERM');
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 3000).unref();
    };

    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, opts.timeoutMs);
    timer.unref();

    const onAbort = () => {
      aborted = true;
      kill();
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => {
      if (outBytes < maxOut) {
        const room = maxOut - outBytes;
        outChunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
        outBytes += Math.min(chunk.length, room);
        if (chunk.length > room) stdoutTruncated = true;
      } else {
        stdoutTruncated = true;
      }
      if (opts.onStdoutLine) {
        outLineBuf += chunk.toString('utf8');
        const lines = outLineBuf.split(/\r?\n|\r/);
        outLineBuf = lines.pop() ?? '';
        if (outLineBuf.length > 64 * 1024) outLineBuf = '';
        for (const l of lines) if (l) opts.onStdoutLine(l);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (stderr.length < maxErr) stderr += text.slice(0, maxErr - stderr.length);
      if (opts.onStderrLine) {
        errLineBuf += text;
        const lines = errLineBuf.split(/\r?\n|\r/);
        errLineBuf = lines.pop() ?? '';
        if (errLineBuf.length > 64 * 1024) errLineBuf = '';
        for (const l of lines) if (l) opts.onStderrLine(l);
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      if (opts.onStdoutLine && outLineBuf) opts.onStdoutLine(outLineBuf);
      if (opts.onStderrLine && errLineBuf) opts.onStderrLine(errLineBuf);
      resolve({
        code,
        signal,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr,
        timedOut,
        aborted,
        stdoutTruncated,
      });
    });
  });
}
