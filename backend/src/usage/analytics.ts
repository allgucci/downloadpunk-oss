import { sql, type RawBuilder } from 'kysely';
import type { Db } from '../db/database.js';
import { AppError } from '../errors.js';
import type { SettingsService } from '../settings.js';
import { addDays, daysBetween, localDate, monthStart, startOfLocalDate, type DateRange } from './time.js';

export const PLATFORMS = ['tiktok', 'instagram', 'facebook', 'x'] as const;
export type PlatformFilter = (typeof PLATFORMS)[number];
export const JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted'] as const;

/** Decimal units, used consistently everywhere: 1 MB = 1,000,000 bytes, 1 GB = 1,000,000,000 bytes. */
export const BYTES_PER_GB = 1_000_000_000;

export function estimateEgressCostUsd(bytes: number, pricePerGb: number): number {
  return (bytes / BYTES_PER_GB) * pricePerGb;
}

interface Filters {
  range: DateRange;
  userId?: string;
  platform?: PlatformFilter;
}

function rangeCondition(column: RawBuilder<unknown>, range: DateRange): RawBuilder<unknown>[] {
  const out: RawBuilder<unknown>[] = [];
  if (range.from) out.push(sql`${column} >= ${startOfLocalDate(range.from, range.tz)}`);
  if (range.to) out.push(sql`${column} < ${startOfLocalDate(range.to, range.tz)}`);
  return out;
}

function where(conds: RawBuilder<unknown>[]): RawBuilder<unknown> {
  return conds.length ? sql`WHERE ${sql.join(conds, sql` AND `)}` : sql``;
}

function jobConds(f: Filters, alias = 'j'): RawBuilder<unknown>[] {
  const a = sql.ref(alias);
  const conds = rangeCondition(sql`${a}.requested_at`, f.range);
  if (f.userId) conds.push(sql`${a}.user_id = ${f.userId}`);
  if (f.platform) conds.push(sql`${a}.platform = ${f.platform}`);
  return conds;
}

function transferConds(f: Filters): RawBuilder<unknown>[] {
  const conds = rangeCondition(sql`t.started_at`, f.range);
  if (f.userId) conds.push(sql`t.user_id = ${f.userId}`);
  if (f.platform) conds.push(sql`j.platform = ${f.platform}`);
  return conds;
}

const n = (v: unknown) => Number(v ?? 0);

export class AnalyticsService {
  constructor(
    private readonly db: Db,
    private readonly settings: SettingsService,
  ) {}

  private async jobTotals(f: Filters) {
    const r = await sql<Record<string, unknown>>`
      SELECT
        count(*) FILTER (WHERE status = 'succeeded') AS succeeded,
        count(*) FILTER (WHERE status IN ('failed', 'interrupted')) AS failed,
        count(*) FILTER (WHERE status = 'cancelled') AS cancelled,
        count(*) FILTER (WHERE status IN ('queued', 'running')) AS in_progress,
        coalesce(sum(output_bytes) FILTER (WHERE status = 'succeeded'), 0) AS output_bytes,
        coalesce(sum(source_bytes), 0) AS source_bytes,
        count(source_bytes) AS source_measured_jobs,
        coalesce(sum(processing_ms), 0) AS processing_ms
      FROM download_jobs j ${where(jobConds(f))}`.execute(this.db);
    const row = r.rows[0] ?? {};
    const succeeded = n(row.succeeded);
    const failed = n(row.failed);
    return {
      succeeded,
      failed,
      cancelled: n(row.cancelled),
      inProgress: n(row.in_progress),
      successRate: succeeded + failed > 0 ? succeeded / (succeeded + failed) : null,
      outputBytes: n(row.output_bytes),
      averageOutputBytes: succeeded > 0 ? n(row.output_bytes) / succeeded : null,
      sourceBytes: n(row.source_bytes),
      sourceMeasuredJobs: n(row.source_measured_jobs),
      processingMs: n(row.processing_ms),
    };
  }

  private async transferTotals(f: Filters) {
    const r = await sql<Record<string, unknown>>`
      SELECT
        coalesce(sum(t.bytes_sent), 0) AS bytes_sent,
        count(*) AS transfers,
        count(*) FILTER (WHERE t.full_file AND t.outcome = 'complete' AND NOT t.is_repeat) AS deliveries,
        count(*) FILTER (WHERE t.full_file AND t.outcome = 'complete' AND t.is_repeat) AS repeats,
        count(*) FILTER (WHERE NOT t.full_file AND t.outcome = 'complete') AS partial,
        count(*) FILTER (WHERE t.outcome = 'interrupted') AS interrupted,
        coalesce(sum(t.bytes_sent) FILTER (WHERE t.is_repeat), 0) AS repeat_bytes,
        coalesce(sum(t.bytes_sent) FILTER (WHERE NOT t.full_file AND t.outcome = 'complete'), 0) AS partial_bytes,
        coalesce(sum(t.bytes_sent) FILTER (WHERE t.outcome = 'interrupted'), 0) AS interrupted_bytes,
        coalesce(sum(t.bytes_sent) FILTER (WHERE t.purpose = 'share-preload'), 0) AS share_preload_bytes,
        coalesce(sum(t.bytes_sent) FILTER (WHERE t.purpose = 'preview'), 0) AS preview_bytes
      FROM file_transfers t JOIN download_jobs j ON j.id = t.job_id ${where(transferConds(f))}`.execute(this.db);
    const row = r.rows[0] ?? {};
    return {
      bytesSent: n(row.bytes_sent),
      transfers: n(row.transfers),
      deliveries: n(row.deliveries),
      repeatDeliveries: n(row.repeats),
      partialTransfers: n(row.partial),
      interruptedTransfers: n(row.interrupted),
      repeatBytes: n(row.repeat_bytes),
      partialBytes: n(row.partial_bytes),
      interruptedBytes: n(row.interrupted_bytes),
      sharePreloadBytes: n(row.share_preload_bytes),
      previewBytes: n(row.preview_bytes),
    };
  }

  private async byPlatform(f: Filters) {
    const r = await sql<{ platform: string; succeeded: number; failed: number; output_bytes: number }>`
      SELECT platform,
        count(*) FILTER (WHERE status = 'succeeded') AS succeeded,
        count(*) FILTER (WHERE status IN ('failed', 'interrupted')) AS failed,
        coalesce(sum(output_bytes) FILTER (WHERE status = 'succeeded'), 0) AS output_bytes
      FROM download_jobs j ${where(jobConds(f))} GROUP BY platform`.execute(this.db);
    const map = new Map(r.rows.map((x) => [x.platform, x]));
    return PLATFORMS.map((p) => ({ platform: p, succeeded: n(map.get(p)?.succeeded), failed: n(map.get(p)?.failed), outputBytes: n(map.get(p)?.output_bytes) }));
  }

  /** Daily (or monthly, for long ranges) buckets with zeros filled in. */
  private async series(f: Filters, forceUnit?: 'day' | 'month') {
    const tz = f.range.tz;
    let from = f.range.from;
    let to = f.range.to;
    if (!from || !to) {
      const first = await sql<{ d: string | null }>`
        SELECT to_char(min(requested_at) AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS d FROM download_jobs j ${where(jobConds({ ...f, range: { ...f.range, from: null, to: null } }))}`.execute(this.db);
      const today = localDate(tz);
      from = first.rows[0]?.d ?? today;
      to = addDays(today, 1);
    }
    const unit = forceUnit ?? (daysBetween(from, to) > 92 ? 'month' : 'day');
    const start = unit === 'month' ? monthStart(from) : from;
    const last = unit === 'month' ? monthStart(addDays(to, -1)) : addDays(to, -1);
    const step = unit === 'month' ? '1 month' : '1 day';
    const r = await sql<{ bucket: string; succeeded: number; failed: number; output_bytes: number; bytes_sent: number; processing_ms: number }>`
      WITH jobs AS (
        SELECT date_trunc(${unit}, j.requested_at AT TIME ZONE ${tz})::date AS d,
          count(*) FILTER (WHERE j.status = 'succeeded') AS succeeded,
          count(*) FILTER (WHERE j.status IN ('failed', 'interrupted')) AS failed,
          coalesce(sum(j.output_bytes) FILTER (WHERE j.status = 'succeeded'), 0) AS output_bytes,
          coalesce(sum(j.processing_ms), 0) AS processing_ms
        FROM download_jobs j ${where(jobConds({ ...f, range: { ...f.range, from, to } }))}
        GROUP BY 1
      ), transfers AS (
        SELECT date_trunc(${unit}, t.started_at AT TIME ZONE ${tz})::date AS d, coalesce(sum(t.bytes_sent), 0) AS bytes_sent
        FROM file_transfers t JOIN download_jobs j ON j.id = t.job_id ${where(transferConds({ ...f, range: { ...f.range, from, to } }))}
        GROUP BY 1
      )
      SELECT to_char(b.ts, 'YYYY-MM-DD') AS bucket,
        coalesce(jobs.succeeded, 0) AS succeeded, coalesce(jobs.failed, 0) AS failed,
        coalesce(jobs.output_bytes, 0) AS output_bytes, coalesce(jobs.processing_ms, 0) AS processing_ms,
        coalesce(transfers.bytes_sent, 0) AS bytes_sent
      FROM generate_series(${start}::timestamp, ${last}::timestamp, ${step}::interval) AS b(ts)
      LEFT JOIN jobs ON jobs.d = b.ts::date
      LEFT JOIN transfers ON transfers.d = b.ts::date
      ORDER BY b.ts`.execute(this.db);
    return {
      unit,
      points: r.rows.map((x) => ({ bucket: x.bucket, succeeded: n(x.succeeded), failed: n(x.failed), outputBytes: n(x.output_bytes), bytesSent: n(x.bytes_sent), processingMs: n(x.processing_ms) })),
    };
  }

  private async fixedWindows(userId?: string, platform?: PlatformFilter) {
    const { reportingTimezone: tz } = await this.settings.get();
    const today = localDate(tz);
    const conds = [sql`j.requested_at >= ${startOfLocalDate(monthStart(today), tz)}`, sql`j.status = 'succeeded'`];
    if (userId) conds.push(sql`j.user_id = ${userId}`);
    if (platform) conds.push(sql`j.platform = ${platform}`);
    const r = await sql<{ today: number; month: number }>`
      SELECT count(*) FILTER (WHERE j.requested_at >= ${startOfLocalDate(today, tz)}) AS today, count(*) AS month
      FROM download_jobs j ${where(conds)}`.execute(this.db);
    return { downloadsToday: n(r.rows[0]?.today), downloadsThisMonth: n(r.rows[0]?.month) };
  }

  async overview(range: DateRange) {
    const settings = await this.settings.get();
    const f: Filters = { range };
    const today = localDate(settings.reportingTimezone);
    const [users, jobs, transfers, platforms, series, windows, topDownloads, topBandwidth] = await Promise.all([
      sql<Record<string, unknown>>`
        SELECT
          count(*) FILTER (WHERE status <> 'deleted') AS total,
          count(*) FILTER (WHERE status = 'active') AS active,
          count(*) FILTER (WHERE status = 'disabled') AS disabled,
          count(*) FILTER (WHERE status <> 'deleted' AND (last_activity_at >= ${startOfLocalDate(today, settings.reportingTimezone)} OR last_login_at >= ${startOfLocalDate(today, settings.reportingTimezone)})) AS active_today
        FROM users`.execute(this.db),
      this.jobTotals(f),
      this.transferTotals(f),
      this.byPlatform(f),
      this.series(f),
      this.fixedWindows(),
      sql<{ id: string; username: string | null; succeeded: number; bytes_sent: number }>`
        SELECT u.id, u.username, count(*) AS succeeded, 0 AS bytes_sent
        FROM download_jobs j JOIN users u ON u.id = j.user_id
        ${where([...jobConds(f), sql`j.status = 'succeeded'`])}
        GROUP BY u.id, u.username ORDER BY succeeded DESC, u.username LIMIT 10`.execute(this.db),
      sql<{ id: string; username: string | null; bytes_sent: number }>`
        SELECT u.id, u.username, sum(t.bytes_sent) AS bytes_sent
        FROM file_transfers t JOIN download_jobs j ON j.id = t.job_id JOIN users u ON u.id = t.user_id
        ${where(transferConds(f))}
        GROUP BY u.id, u.username HAVING sum(t.bytes_sent) > 0 ORDER BY bytes_sent DESC, u.username LIMIT 10`.execute(this.db),
    ]);
    const u = users.rows[0] ?? {};
    return {
      range,
      settings,
      users: { total: n(u.total), active: n(u.active), disabled: n(u.disabled), activeToday: n(u.active_today) },
      jobs,
      transfers,
      ...windows,
      estimatedEgressCostUsd: estimateEgressCostUsd(transfers.bytesSent, settings.egressPriceUsdPerGb),
      byPlatform: platforms,
      series,
      topUsersByDownloads: topDownloads.rows.map((r) => ({ userId: r.id, username: r.username, succeeded: n(r.succeeded) })),
      topUsersByBandwidth: topBandwidth.rows.map((r) => ({ userId: r.id, username: r.username, bytesSent: n(r.bytes_sent) })),
    };
  }

  async userAnalytics(userId: string, range: DateRange, platform?: PlatformFilter) {
    const settings = await this.settings.get();
    const f: Filters = { range, userId, platform };
    const today = localDate(settings.reportingTimezone);
    const twelveMonths: DateRange = { preset: 'custom', from: monthStart(addDays(monthStart(today), -330)), to: addDays(today, 1), tz: settings.reportingTimezone };
    const [jobs, transfers, platforms, daily, monthly, windows] = await Promise.all([
      this.jobTotals(f),
      this.transferTotals(f),
      this.byPlatform({ range, userId }),
      this.series(f, 'day'),
      this.series({ ...f, range: twelveMonths }, 'month'),
      this.fixedWindows(userId, platform),
    ]);
    return {
      range,
      platform: platform ?? null,
      settings,
      jobs,
      transfers,
      ...windows,
      estimatedEgressCostUsd: estimateEgressCostUsd(transfers.bytesSent, settings.egressPriceUsdPerGb),
      byPlatform: platforms,
      daily,
      monthly,
    };
  }

  async activity(q: { range: DateRange; userId?: string; platform?: PlatformFilter; status?: (typeof JOB_STATUSES)[number]; page?: number; pageSize?: number }) {
    const page = Math.max(1, Math.floor(q.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Math.floor(q.pageSize ?? 25)));
    const conds = jobConds({ range: q.range, userId: q.userId, platform: q.platform });
    if (q.status) conds.push(sql`j.status = ${q.status}`);
    if (q.range.from && q.range.to && daysBetween(q.range.from, q.range.to) < 0) throw new AppError('INVALID_INPUT', 'Invalid range.');
    const rows = await sql<Record<string, unknown>>`
      SELECT j.id, j.user_id, u.username, j.platform, j.status, j.failure_code, j.requested_at, j.started_at, j.completed_at,
        j.processing_ms, j.width, j.height, j.duration_sec, j.output_bytes, j.source_bytes, j.video_codec, j.audio_codec,
        j.audio_present, j.reencoded, j.first_delivered_at,
        coalesce(t.bytes_sent, 0) AS bytes_sent, coalesce(t.transfers, 0) AS transfers,
        coalesce(t.deliveries, 0) AS deliveries, coalesce(t.partial, 0) AS partial, coalesce(t.interrupted, 0) AS interrupted
      FROM download_jobs j JOIN users u ON u.id = j.user_id
      LEFT JOIN LATERAL (
        SELECT sum(bytes_sent) AS bytes_sent, count(*) AS transfers,
          count(*) FILTER (WHERE full_file AND outcome = 'complete') AS deliveries,
          count(*) FILTER (WHERE NOT full_file AND outcome = 'complete') AS partial,
          count(*) FILTER (WHERE outcome = 'interrupted') AS interrupted
        FROM file_transfers WHERE job_id = j.id
      ) t ON true
      ${where(conds)}
      ORDER BY j.requested_at DESC, j.id
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`.execute(this.db);
    const total = await sql<{ n: number }>`SELECT count(*) AS n FROM download_jobs j ${where(conds)}`.execute(this.db);
    const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : null);
    return {
      page,
      pageSize,
      total: n(total.rows[0]?.n),
      items: rows.rows.map((r) => {
        const deliveries = n(r.deliveries);
        return {
          id: r.id as string,
          userId: r.user_id as string,
          username: (r.username as string | null) ?? null,
          platform: r.platform as string,
          status: r.status as string,
          failureCode: (r.failure_code as string | null) ?? null,
          requestedAt: iso(r.requested_at),
          startedAt: iso(r.started_at),
          completedAt: iso(r.completed_at),
          processingMs: r.processing_ms === null ? null : n(r.processing_ms),
          width: (r.width as number | null) ?? null,
          height: (r.height as number | null) ?? null,
          durationSec: (r.duration_sec as number | null) ?? null,
          outputBytes: r.output_bytes === null ? null : n(r.output_bytes),
          sourceBytes: r.source_bytes === null ? null : n(r.source_bytes),
          videoCodec: (r.video_codec as string | null) ?? null,
          audioCodec: (r.audio_codec as string | null) ?? null,
          audioPresent: (r.audio_present as boolean | null) ?? null,
          reencoded: (r.reencoded as boolean | null) ?? null,
          firstDeliveredAt: iso(r.first_delivered_at),
          bytesSent: n(r.bytes_sent),
          transfers: n(r.transfers),
          deliveries,
          repeatDeliveries: Math.max(0, deliveries - 1),
          partialTransfers: n(r.partial),
          interruptedTransfers: n(r.interrupted),
          delivery: deliveries > 0 ? 'delivered' : n(r.partial) > 0 ? 'partial' : n(r.interrupted) > 0 ? 'interrupted' : 'not-transferred',
        };
      }),
    };
  }

  async audit(q: { page?: number; pageSize?: number; targetUserId?: string }) {
    const page = Math.max(1, Math.floor(q.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Math.floor(q.pageSize ?? 50)));
    const conds: RawBuilder<unknown>[] = [];
    if (q.targetUserId) conds.push(sql`a.target_user_id = ${q.targetUserId}`);
    const rows = await sql<Record<string, unknown>>`
      SELECT a.id, a.occurred_at, a.action, a.details, a.actor_user_id, actor.username AS actor_username, a.target_user_id, target.username AS target_username
      FROM audit_events a
      LEFT JOIN users actor ON actor.id = a.actor_user_id
      LEFT JOIN users target ON target.id = a.target_user_id
      ${where(conds)}
      ORDER BY a.occurred_at DESC, a.id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`.execute(this.db);
    const total = await sql<{ n: number }>`SELECT count(*) AS n FROM audit_events a ${where(conds)}`.execute(this.db);
    return {
      page,
      pageSize,
      total: n(total.rows[0]?.n),
      items: rows.rows.map((r) => ({
        id: n(r.id),
        occurredAt: (r.occurred_at as Date).toISOString(),
        action: r.action as string,
        details: r.details as Record<string, unknown>,
        actorUserId: (r.actor_user_id as string | null) ?? null,
        actorUsername: (r.actor_username as string | null) ?? null,
        targetUserId: (r.target_user_id as string | null) ?? null,
        targetUsername: (r.target_username as string | null) ?? null,
      })),
    };
  }
}
