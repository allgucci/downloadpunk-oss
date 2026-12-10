import { randomUUID } from 'node:crypto';
import { AppError, toAppError, type ErrorCode } from '../errors.js';
import { parseVideoUrl, type ParsedVideoUrl, type Platform } from '../platforms/detect.js';
import type { TempStore } from '../storage/tempStore.js';

export type JobStatus = 'queued' | 'resolving' | 'extracting' | 'downloading' | 'processing' | 'ready' | 'failed' | 'expired';

export interface JobProgress {
  percent?: number;
  downloadedBytes?: number;
  totalBytes?: number;
}

export interface JobResult {
  filePath: string;
  fileName: string;
  sizeBytes: number;
  width: number;
  height: number;
  fps?: number;
  durationSec?: number;
  videoCodec: string;
  audioCodec?: string;
  title?: string;
  uploader?: string;
  thumbnail?: string;
  sourceUrl: string;
  /** See FormatSelection.watermark. */
  watermark: 'clean-source' | 'watermarked' | 'not-applicable';
  reencoded: { video: boolean; audio: boolean };
  sourceFormat: string;
  /**
   * What happened to the soundtrack, measured from the final file:
   *  - 'present':          the file contains audio.
   *  - 'none':             the platform offered no audio and reports none for this video.
   *  - 'unavailable':      Instagram offered no audio stream; the original may still have sound (unknown).
   *  - 'retrieval-failed': an audio stream was offered but could not be downloaded.
   *  - 'merge-failed':     audio was expected but is missing from the prepared file.
   */
  audioStatus: AudioStatus;
  /** True when a lower-resolution complete stream was used because the separate audio could not be retrieved. */
  audioFallback?: boolean;
  /** The post held several videos; this is the one that was saved (X). */
  item?: { index: number; count: number };
  /** Media payload received from the platform: the total size of the stream files downloaded (all attempts). */
  sourceBytes?: number;
}

export type AudioStatus = 'present' | 'none' | 'unavailable' | 'retrieval-failed' | 'merge-failed';

export interface Job {
  id: string;
  /** Immutable database id of the account that owns this job. Only that account can see or download it. */
  userId: string;
  createdAt: number;
  startedAt?: number;
  updatedAt: number;
  expiresAt?: number;
  input: string;
  parsed: ParsedVideoUrl;
  platform: Platform;
  status: JobStatus;
  progress: JobProgress;
  error?: { code: ErrorCode; message: string };
  result?: JobResult;
  title?: string;
  thumbnail?: string;
}

export interface JobContext {
  id: string;
  dir: string;
  parsed: ParsedVideoUrl;
  signal: AbortSignal;
  update(status: Exclude<JobStatus, 'ready' | 'failed' | 'expired' | 'queued'>, progress?: JobProgress): void;
  setMeta(meta: { title?: string; thumbnail?: string }): void;
}

export type JobPipeline = (ctx: JobContext) => Promise<JobResult>;

export type JobSettlement =
  | { status: 'succeeded'; processingMs: number; result: JobResult }
  | { status: 'failed'; processingMs?: number; code: ErrorCode }
  | { status: 'cancelled'; processingMs?: number };

/** Usage-accounting hooks. They must not throw (failures are the hook's responsibility). */
export interface JobHooks {
  onStarted?(job: Job): void;
  onSettled?(job: Job, outcome: JobSettlement): void;
}

export interface JobManagerOptions {
  pipeline: JobPipeline;
  store: TempStore;
  maxConcurrent: number;
  maxQueued: number;
  jobTimeoutMs: number;
  fileTtlMs: number;
  /** How long failed/expired job records are kept for status polling. */
  recordRetentionMs?: number;
  maxRecords?: number;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
  hooks?: JobHooks;
}

const TERMINAL: ReadonlySet<JobStatus> = new Set(['ready', 'failed', 'expired']);
const LIVE: ReadonlySet<JobStatus> = new Set(['queued', 'resolving', 'extracting', 'downloading', 'processing', 'ready']);

export class JobManager {
  private readonly jobs = new Map<string, Job>();
  private readonly queue: string[] = [];
  private readonly controllers = new Map<string, AbortController>();
  private running = 0;
  private sweeper?: NodeJS.Timeout;
  private readonly opts: Required<Omit<JobManagerOptions, 'logger' | 'hooks'>> & { logger: Pick<Console, 'info' | 'warn' | 'error'>; hooks: JobHooks };

  constructor(opts: JobManagerOptions) {
    this.opts = {
      recordRetentionMs: 15 * 60_000,
      maxRecords: 200,
      logger: console,
      hooks: {},
      ...opts,
    };
  }

  private settle(job: Job, outcome: JobSettlement): void {
    try {
      this.opts.hooks.onSettled?.(job, outcome);
    } catch (err) {
      this.opts.logger.error(`[job ${job.id}] settle hook failed`, err);
    }
  }

  /** The live (not failed/expired) job of this user for the same video, if any. Never another user's job. */
  findLive(userId: string, dedupeKey: string): Job | undefined {
    for (const job of this.jobs.values()) {
      if (job.userId === userId && job.parsed.dedupeKey === dedupeKey && LIVE.has(job.status)) return job;
    }
    return undefined;
  }

  /** False when the global concurrency limit and the queue are both full. */
  hasCapacity(): boolean {
    return !(this.running >= this.opts.maxConcurrent && this.queue.length >= this.opts.maxQueued);
  }

  /**
   * Creates a job for a pasted URL, or returns the existing live job for the same video so repeated
   * submissions (double taps, duplicate paste events, retries) never process a video twice.
   */
  create(input: string | ParsedVideoUrl, owner: { userId: string; id?: string }): { job: Job; deduped: boolean } {
    const parsed = typeof input === 'string' ? parseVideoUrl(input) : input;
    const existing = this.findLive(owner.userId, parsed.dedupeKey);
    if (existing) return { job: existing, deduped: true };
    if (!this.hasCapacity()) {
      throw new AppError('BUSY', 'DownloadPunk is busy with other videos. Try again in a minute.');
    }
    const now = Date.now();
    const job: Job = {
      id: owner.id ?? randomUUID(),
      userId: owner.userId,
      createdAt: now,
      updatedAt: now,
      input: parsed.url,
      parsed,
      platform: parsed.platform,
      status: 'queued',
      progress: {},
    };
    this.jobs.set(job.id, job);
    this.queue.push(job.id);
    this.trimRecords();
    this.pump();
    return { job, deduped: false };
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  list(): Job[] {
    return [...this.jobs.values()];
  }

  stats() {
    return { running: this.running, queued: this.queue.length, records: this.jobs.size };
  }

  /** Cancels (if running) and deletes a job and its files. */
  async remove(id: string): Promise<boolean> {
    const job = this.jobs.get(id);
    if (!job) return false;
    if (!TERMINAL.has(job.status)) {
      this.settle(job, { status: 'cancelled', processingMs: job.startedAt ? Date.now() - job.startedAt : undefined });
    }
    this.controllers.get(id)?.abort(new AppError('TIMEOUT', 'Cancelled.'));
    const qi = this.queue.indexOf(id);
    if (qi >= 0) this.queue.splice(qi, 1);
    this.jobs.delete(id);
    await this.opts.store.remove(id).catch(() => undefined);
    return true;
  }

  /** Cancels and deletes every job of one user (account disabled, deleted or signed out everywhere). */
  async removeForUser(userId: string): Promise<number> {
    const ids = [...this.jobs.values()].filter((j) => j.userId === userId).map((j) => j.id);
    for (const id of ids) await this.remove(id);
    return ids.length;
  }

  private pump(): void {
    while (this.running < this.opts.maxConcurrent && this.queue.length > 0) {
      const id = this.queue.shift()!;
      const job = this.jobs.get(id);
      if (!job || job.status !== 'queued') continue;
      this.running++;
      void this.execute(job).finally(() => {
        this.running--;
        this.pump();
      });
    }
  }

  private touch(job: Job, patch: Partial<Job>): void {
    Object.assign(job, patch, { updatedAt: Date.now() });
  }

  private async execute(job: Job): Promise<void> {
    const controller = new AbortController();
    this.controllers.set(job.id, controller);
    const timer = setTimeout(
      () => controller.abort(new AppError('TIMEOUT', 'Processing took too long and was stopped.')),
      this.opts.jobTimeoutMs,
    );
    timer.unref();

    let dir: string | undefined;
    job.startedAt = Date.now();
    try {
      this.opts.hooks.onStarted?.(job);
    } catch (err) {
      this.opts.logger.error(`[job ${job.id}] start hook failed`, err);
    }
    try {
      dir = await this.opts.store.create(job.id);
      const ctx: JobContext = {
        id: job.id,
        dir,
        parsed: job.parsed,
        signal: controller.signal,
        update: (status, progress) => {
          if (controller.signal.aborted || TERMINAL.has(job.status)) return;
          this.touch(job, { status, progress: progress ?? {} });
        },
        setMeta: (meta) => this.touch(job, { title: meta.title ?? job.title, thumbnail: meta.thumbnail ?? job.thumbnail }),
      };
      this.touch(job, { status: 'resolving' });
      const result = await this.opts.pipeline(ctx);
      if (controller.signal.aborted) throw controller.signal.reason ?? new AppError('TIMEOUT', 'Cancelled.');
      if (!this.opts.store.contains(job.id, result.filePath)) {
        throw new AppError('PROCESSING_FAILED', 'Prepared file is outside the job directory.');
      }
      if (!this.jobs.has(job.id)) {
        // Deleted while running (already recorded as cancelled).
        await this.opts.store.remove(job.id).catch(() => undefined);
        return;
      }
      this.settle(job, { status: 'succeeded', processingMs: Date.now() - job.startedAt, result });
      this.touch(job, {
        status: 'ready',
        result,
        progress: { percent: 100 },
        expiresAt: Date.now() + this.opts.fileTtlMs,
      });
      this.opts.logger.info(`[job ${job.id}] ready (${job.platform}, ${result.width}x${result.height}, ${result.sizeBytes} bytes)`);
    } catch (err) {
      const reason = controller.signal.aborted && controller.signal.reason instanceof AppError ? controller.signal.reason : err;
      const appErr = toAppError(reason);
      if (appErr.code === 'INTERNAL' || appErr.code === 'PROCESSING_FAILED') {
        this.opts.logger.error(`[job ${job.id}] failed:`, appErr.message, appErr.cause ?? '');
      } else {
        this.opts.logger.warn(`[job ${job.id}] failed: ${appErr.code} ${appErr.message}`);
      }
      // Failed jobs never keep files: delete them before the failure becomes visible.
      await this.opts.store.remove(job.id).catch(() => undefined);
      if (this.jobs.has(job.id)) this.settle(job, { status: 'failed', processingMs: Date.now() - (job.startedAt ?? Date.now()), code: appErr.code });
      this.touch(job, { status: 'failed', error: { code: appErr.code, message: appErr.message }, result: undefined });
    } finally {
      clearTimeout(timer);
      this.controllers.delete(job.id);
    }
  }

  private trimRecords(): void {
    if (this.jobs.size <= this.opts.maxRecords) return;
    const removable = [...this.jobs.values()]
      .filter((j) => j.status === 'failed' || j.status === 'expired')
      .sort((a, b) => a.updatedAt - b.updatedAt);
    for (const j of removable) {
      if (this.jobs.size <= this.opts.maxRecords) break;
      this.jobs.delete(j.id);
    }
  }

  /** Expires ready jobs past their TTL, forgets old records and deletes orphaned temp directories. */
  async sweep(now = Date.now()): Promise<{ expired: string[]; orphansRemoved: string[] }> {
    const expired: string[] = [];
    for (const job of this.jobs.values()) {
      if (job.status === 'ready' && job.expiresAt !== undefined && job.expiresAt <= now) {
        // Mark first so no new download can start, then delete.
        this.touch(job, { status: 'expired', result: undefined });
        await this.opts.store.remove(job.id).catch(() => undefined);
        expired.push(job.id);
      } else if ((job.status === 'failed' || job.status === 'expired') && now - job.updatedAt > this.opts.recordRetentionMs) {
        this.jobs.delete(job.id);
      }
    }
    const live = new Set([...this.jobs.values()].filter((j) => LIVE.has(j.status)).map((j) => j.id));
    const orphansRemoved = await this.opts.store.sweep(live);
    return { expired, orphansRemoved };
  }

  startSweeper(intervalMs = 60_000): void {
    this.stopSweeper();
    this.sweeper = setInterval(() => {
      this.sweep().catch((err) => this.opts.logger.error('Sweep failed', err));
    }, intervalMs);
    this.sweeper.unref();
  }

  stopSweeper(): void {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = undefined;
  }

  /** Aborts all running jobs (used on shutdown). */
  abortAll(): void {
    for (const c of this.controllers.values()) c.abort(new AppError('TIMEOUT', 'Server is shutting down.'));
  }
}
