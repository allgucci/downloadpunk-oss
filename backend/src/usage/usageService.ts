import { sql, type Kysely } from 'kysely';
import type { Database, Db, TransferPurpose } from '../db/database.js';
import { AppError, type ErrorCode } from '../errors.js';
import type { SettingsService } from '../settings.js';
import { addDays, localDate, monthStart, nextMonthStart, startOfLocalDate } from './time.js';

export interface UserLimits {
  dailyDownloads: number | null;
  monthlyDownloads: number | null;
  monthlyTransferBytes: number | null;
  maxConcurrentJobs: number | null;
}

export const NO_LIMITS: UserLimits = { dailyDownloads: null, monthlyDownloads: null, monthlyTransferBytes: null, maxConcurrentJobs: null };

export type JobOutcome =
  | {
      status: 'succeeded';
      processingMs: number;
      result: { width: number; height: number; durationSec?: number; sizeBytes: number; sourceBytes?: number; videoCodec: string; audioCodec?: string; reencoded: boolean };
    }
  | { status: 'failed'; processingMs?: number; code: ErrorCode | string }
  | { status: 'cancelled'; processingMs?: number };

export interface TransferRecord {
  id: string;
  jobId: string;
  userId: string;
  sessionId: string | null;
  startedAt: Date;
  endedAt: Date;
  httpStatus: number;
  rangeStart: number | null;
  rangeEnd: number | null;
  fileBytes: number;
  bytesSent: number;
  complete: boolean;
  fullFile: boolean;
  purpose: TransferPurpose;
}

const GB = 1_000_000_000;
export function formatBytesShort(bytes: number): string {
  if (bytes >= GB) return `${(bytes / GB).toFixed(bytes % GB === 0 ? 0 : 2)} GB`;
  if (bytes >= 1_000_000) return `${Math.round(bytes / 1_000_000)} MB`;
  return `${Math.ceil(bytes / 1000)} kB`;
}

/**
 * Authoritative, server-side usage accounting and quota enforcement.
 *
 * Every write is idempotent:
 *  - a job row is created once (primary key = server-generated job id);
 *  - a job's terminal state is recorded only by the first transition out of queued/running;
 *  - transfer events use a server-generated id per HTTP response and ON CONFLICT DO NOTHING.
 */
export class UsageService {
  private readonly pending = new Set<Promise<unknown>>();
  private readonly logger: Pick<Console, 'warn' | 'error' | 'info'>;

  constructor(
    private readonly db: Db,
    private readonly settings: SettingsService,
    logger?: Pick<Console, 'warn' | 'error' | 'info'>,
  ) {
    this.logger = logger ?? console;
  }

  async getLimits(userId: string): Promise<UserLimits> {
    const row = await this.db.selectFrom('user_limits').selectAll().where('user_id', '=', userId).executeTakeFirst();
    if (!row) return NO_LIMITS;
    return {
      dailyDownloads: row.daily_downloads,
      monthlyDownloads: row.monthly_downloads,
      monthlyTransferBytes: row.monthly_transfer_bytes,
      maxConcurrentJobs: row.max_concurrent_jobs,
    };
  }

  /**
   * Reserves a slot for a new job and records it. Runs in a transaction that first locks the user's row
   * (SELECT … FOR UPDATE), so parallel requests from the same user are checked one after another and cannot
   * jointly exceed a limit. Queued and running jobs count towards the daily/monthly limits until they fail.
   */
  async reserveJob(job: { id: string; userId: string; platform: string }): Promise<void> {
    const { reportingTimezone: tz } = await this.settings.get();
    const today = localDate(tz);
    await this.db.transaction().execute(async (trx) => {
      const user = await trx.selectFrom('users').select(['id', 'status']).where('id', '=', job.userId).forUpdate().executeTakeFirst();
      if (!user || user.status !== 'active') throw new AppError('UNAUTHORIZED', 'Please sign in.');
      const limits = await trx.selectFrom('user_limits').selectAll().where('user_id', '=', job.userId).executeTakeFirst();
      if (limits) {
        const counts = await trx
          .selectFrom('download_jobs')
          .select([
            sql<number>`count(*) FILTER (WHERE status IN ('queued', 'running'))`.as('active'),
            sql<number>`count(*) FILTER (WHERE status IN ('queued', 'running', 'succeeded') AND requested_at >= ${startOfLocalDate(today, tz)})`.as('today'),
            sql<number>`count(*) FILTER (WHERE status IN ('queued', 'running', 'succeeded') AND requested_at >= ${startOfLocalDate(monthStart(today), tz)})`.as('month'),
          ])
          .where('user_id', '=', job.userId)
          .where('requested_at', '>=', startOfLocalDate(addDays(monthStart(today), -1), tz))
          .executeTakeFirstOrThrow();
        // Active jobs can be older than the month window only in theory (jobs time out after minutes).
        if (limits.max_concurrent_jobs !== null && Number(counts.active) >= limits.max_concurrent_jobs) {
          throw new AppError(
            'LIMIT_REACHED',
            limits.max_concurrent_jobs === 1
              ? 'Your account can prepare one video at a time. Wait for the current video to finish.'
              : `Your account can prepare ${limits.max_concurrent_jobs} videos at a time. Wait for one to finish.`,
          );
        }
        if (limits.daily_downloads !== null && Number(counts.today) >= limits.daily_downloads) {
          throw new AppError('LIMIT_REACHED', `You have reached your daily limit of ${limits.daily_downloads} video${limits.daily_downloads === 1 ? '' : 's'}. It resets at midnight (${tz}).`);
        }
        if (limits.monthly_downloads !== null && Number(counts.month) >= limits.monthly_downloads) {
          throw new AppError('LIMIT_REACHED', `You have reached your monthly limit of ${limits.monthly_downloads} video${limits.monthly_downloads === 1 ? '' : 's'}. It resets on ${nextMonthStart(today)} (${tz}).`);
        }
        if (limits.monthly_transfer_bytes !== null) {
          const sent = await this.monthlyBytesSent(trx, job.userId, today, tz);
          if (sent >= limits.monthly_transfer_bytes) throw transferLimitError(limits.monthly_transfer_bytes, today, tz);
        }
      }
      await trx.insertInto('download_jobs').values({ id: job.id, user_id: job.userId, platform: job.platform, status: 'queued' }).execute();
      await trx.updateTable('users').set({ last_activity_at: new Date() }).where('id', '=', job.userId).execute();
    });
  }

  /** Refuses a new file transfer once the user's monthly transfer limit is used up. */
  async assertTransferAllowed(userId: string): Promise<void> {
    const limits = await this.db.selectFrom('user_limits').select('monthly_transfer_bytes').where('user_id', '=', userId).executeTakeFirst();
    if (!limits?.monthly_transfer_bytes) return;
    const { reportingTimezone: tz } = await this.settings.get();
    const today = localDate(tz);
    const sent = await this.monthlyBytesSent(this.db, userId, today, tz);
    if (sent >= limits.monthly_transfer_bytes) throw transferLimitError(limits.monthly_transfer_bytes, today, tz);
  }

  private async monthlyBytesSent(db: Kysely<Database>, userId: string, today: string, tz: string): Promise<number> {
    const row = await db
      .selectFrom('file_transfers')
      .select(sql<number>`coalesce(sum(bytes_sent), 0)`.as('bytes'))
      .where('user_id', '=', userId)
      .where('started_at', '>=', startOfLocalDate(monthStart(today), tz))
      .executeTakeFirstOrThrow();
    return Number(row.bytes);
  }

  markStarted(jobId: string): Promise<void> {
    return this.track(this.db.updateTable('download_jobs').set({ status: 'running', started_at: new Date() }).where('id', '=', jobId).where('status', '=', 'queued').execute());
  }

  /** Records a job's final state. Only the first terminal transition is recorded (idempotent). */
  settle(jobId: string, outcome: JobOutcome): Promise<void> {
    const now = new Date();
    const base = { status: outcome.status, completed_at: now, processing_ms: outcome.processingMs !== undefined ? Math.max(0, Math.round(outcome.processingMs)) : null };
    const values =
      outcome.status === 'succeeded'
        ? {
            ...base,
            width: outcome.result.width,
            height: outcome.result.height,
            duration_sec: outcome.result.durationSec ?? null,
            output_bytes: outcome.result.sizeBytes,
            source_bytes: outcome.result.sourceBytes ?? null,
            video_codec: outcome.result.videoCodec.slice(0, 32),
            audio_codec: outcome.result.audioCodec?.slice(0, 32) ?? null,
            audio_present: Boolean(outcome.result.audioCodec),
            reencoded: outcome.result.reencoded,
          }
        : { ...base, failure_code: outcome.status === 'failed' ? String(outcome.code).slice(0, 64) : null };
    return this.track(this.db.updateTable('download_jobs').set(values).where('id', '=', jobId).where('status', 'in', ['queued', 'running']).execute());
  }

  /** Records one HTTP response that carried video payload (idempotent on the event id). */
  async recordTransfer(t: TransferRecord): Promise<void> {
    await this.track(
      this.db.transaction().execute(async (trx) => {
        const inserted = await trx
          .insertInto('file_transfers')
          .values({
            id: t.id,
            job_id: t.jobId,
            user_id: t.userId,
            session_id: t.sessionId,
            started_at: t.startedAt,
            ended_at: t.endedAt,
            http_status: t.httpStatus,
            range_start: t.rangeStart,
            range_end: t.rangeEnd,
            file_bytes: t.fileBytes,
            bytes_sent: t.bytesSent,
            outcome: t.complete ? 'complete' : 'interrupted',
            full_file: t.fullFile,
            purpose: t.purpose,
          })
          .onConflict((oc) => oc.column('id').doNothing())
          .returning('id')
          .executeTakeFirst();
        if (!inserted) return;
        if (t.complete && t.fullFile) {
          const first = await trx
            .updateTable('download_jobs')
            .set({ first_delivered_at: t.endedAt })
            .where('id', '=', t.jobId)
            .where('first_delivered_at', 'is', null)
            .returning('id')
            .executeTakeFirst();
          if (!first) await trx.updateTable('file_transfers').set({ is_repeat: true }).where('id', '=', t.id).execute();
        }
        await trx.updateTable('users').set({ last_activity_at: t.endedAt }).where('id', '=', t.userId).execute();
      }),
    );
  }

  /** Jobs that were queued or running when the server stopped can never finish: mark them interrupted. */
  async reconcileInterrupted(): Promise<number> {
    const res = await this.db
      .updateTable('download_jobs')
      .set({ status: 'interrupted', failure_code: 'SERVER_RESTART', completed_at: new Date() })
      .where('status', 'in', ['queued', 'running'])
      .executeTakeFirst();
    return Number(res.numUpdatedRows ?? 0);
  }

  /**
   * Privacy retention (optional, configured by the operator): deletes finished job records older than
   * `usageDays` together with their file-transfer records, and audit events older than `auditDays`. Queued and
   * running jobs are never touched. Returns the number of rows deleted per table.
   */
  async purgeOlderThan(opts: { usageDays?: number; auditDays?: number }, now = Date.now()): Promise<{ jobs: number; transfers: number; audit: number }> {
    const out = { jobs: 0, transfers: 0, audit: 0 };
    if (opts.usageDays) {
      const cutoff = new Date(now - opts.usageDays * 86_400_000);
      await this.db.transaction().execute(async (trx) => {
        const old = trx.selectFrom('download_jobs').select('id').where('requested_at', '<', cutoff).where('status', 'not in', ['queued', 'running']);
        const t = await trx.deleteFrom('file_transfers').where('job_id', 'in', old).executeTakeFirst();
        const j = await trx.deleteFrom('download_jobs').where('requested_at', '<', cutoff).where('status', 'not in', ['queued', 'running']).executeTakeFirst();
        out.transfers = Number(t.numDeletedRows ?? 0);
        out.jobs = Number(j.numDeletedRows ?? 0);
      });
    }
    if (opts.auditDays) {
      const cutoff = new Date(now - opts.auditDays * 86_400_000);
      const a = await this.db.deleteFrom('audit_events').where('occurred_at', '<', cutoff).executeTakeFirst();
      out.audit = Number(a.numDeletedRows ?? 0);
    }
    return out;
  }

  /** What a signed-in user may see about their own account. */
  async accountSummary(userId: string) {
    const { reportingTimezone: tz } = await this.settings.get();
    const today = localDate(tz);
    const [jobs, sent, limits] = await Promise.all([
      this.db
        .selectFrom('download_jobs')
        .select([
          sql<number>`count(*) FILTER (WHERE status = 'succeeded' AND requested_at >= ${startOfLocalDate(today, tz)})`.as('today'),
          sql<number>`count(*) FILTER (WHERE status = 'succeeded')`.as('month'),
        ])
        .where('user_id', '=', userId)
        .where('requested_at', '>=', startOfLocalDate(monthStart(today), tz))
        .executeTakeFirstOrThrow(),
      this.monthlyBytesSent(this.db, userId, today, tz),
      this.getLimits(userId),
    ]);
    return {
      timezone: tz,
      usage: { downloadsToday: Number(jobs.today), downloadsThisMonth: Number(jobs.month), bytesThisMonth: sent },
      limits,
    };
  }

  /** Waits for background writes (used by tests and on shutdown). */
  async flush(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }

  private track<T>(p: Promise<T>): Promise<void> {
    const wrapped = p.then(
      () => undefined,
      (err: unknown) => {
        this.logger.error('Usage recording failed:', (err as Error).message);
      },
    );
    this.pending.add(wrapped);
    void wrapped.finally(() => this.pending.delete(wrapped));
    return wrapped;
  }
}

function transferLimitError(limitBytes: number, today: string, tz: string): AppError {
  return new AppError('LIMIT_REACHED', `You have used your monthly data allowance of ${formatBytesShort(limitBytes)}. It resets on ${nextMonthStart(today)} (${tz}).`);
}
