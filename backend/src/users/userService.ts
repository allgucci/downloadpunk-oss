import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import { revokeUserSessions } from '../auth/authService.js';
import { hashPassword, normalizeUsername, validateNewPassword, validateUsername } from '../auth/passwords.js';
import type { Database, Db, Role, UserStatus } from '../db/database.js';
import { AppError } from '../errors.js';
import type { SettingsService } from '../settings.js';
import { localDate, monthStart, startOfLocalDate } from '../usage/time.js';
import { NO_LIMITS, type UserLimits } from '../usage/usageService.js';

export interface UserView {
  id: string;
  username: string;
  role: Role;
  status: Exclude<UserStatus, 'deleted'>;
  createdAt: string;
  lastLoginAt: string | null;
  lastDownloadActivityAt: string | null;
  stats: { lifetimeDownloads: number; monthlyDownloads: number; monthlyBytesSent: number; lifetimeBytesSent: number };
}

interface UserRow {
  id: string;
  username: string;
  role: Role;
  status: Exclude<UserStatus, 'deleted'>;
  created_at: Date;
  last_login_at: Date | null;
  last_download_activity_at: Date | null;
  lifetime_downloads: number;
  lifetime_bytes: number;
  monthly_downloads: number;
  monthly_bytes: number;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function toView(r: UserRow): UserView {
  return {
    id: r.id,
    username: r.username,
    role: r.role,
    status: r.status,
    createdAt: r.created_at.toISOString(),
    lastLoginAt: iso(r.last_login_at),
    lastDownloadActivityAt: iso(r.last_download_activity_at),
    stats: {
      lifetimeDownloads: Number(r.lifetime_downloads),
      monthlyDownloads: Number(r.monthly_downloads),
      monthlyBytesSent: Number(r.monthly_bytes),
      lifetimeBytesSent: Number(r.lifetime_bytes),
    },
  };
}

// Explicit, strict input schemas: unknown fields are rejected, so a request can never set columns such as
// status, password_hash or created_by directly (mass-assignment protection).
export const createUserBody = z.object({ username: z.string().max(64), password: z.string().max(1024) }).strict();
export const updateUserBody = z.object({ username: z.string().max(64).optional(), role: z.enum(['admin', 'user']).optional() }).strict();
export const passwordBody = z.object({ password: z.string().max(1024) }).strict();
const limitInt = z.number().int().positive().max(1_000_000).nullable();
export const limitsBody = z
  .object({
    dailyDownloads: limitInt,
    monthlyDownloads: limitInt,
    monthlyTransferBytes: z.number().int().positive().max(1e15).nullable(),
    maxConcurrentJobs: z.number().int().positive().max(20).nullable(),
  })
  .strict();

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new AppError('INVALID_INPUT', r.error.issues[0]?.message ? `Invalid request: ${r.error.issues[0].message}` : 'Invalid request.');
  return r.data;
}

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string })?.code === '23505';
}

export interface ListUsersQuery {
  q?: string;
  status?: 'all' | 'active' | 'disabled';
  page?: number;
  pageSize?: number;
}

export class UserService {
  constructor(
    private readonly db: Db,
    private readonly settings: SettingsService,
    /** Called after an account loses access (disabled/deleted): cancels its running jobs and deletes its files. */
    private readonly onAccessRevoked: (userId: string) => Promise<void> = async () => undefined,
  ) {}

  private async monthStartSql() {
    const { reportingTimezone: tz } = await this.settings.get();
    return startOfLocalDate(monthStart(localDate(tz)), tz);
  }

  private baseQuery(monthStartExpr: ReturnType<typeof startOfLocalDate>) {
    return sql<UserRow>`
      SELECT u.id, u.username, u.role, u.status, u.created_at, u.last_login_at,
        s.last_download_activity_at, s.succeeded AS lifetime_downloads, s.bytes_sent AS lifetime_bytes,
        coalesce(m.downloads, 0) AS monthly_downloads, coalesce(mt.bytes, 0) AS monthly_bytes
      FROM users u
      JOIN user_usage_summary s ON s.user_id = u.id
      LEFT JOIN LATERAL (
        SELECT count(*) AS downloads FROM download_jobs
        WHERE user_id = u.id AND status = 'succeeded' AND requested_at >= ${monthStartExpr}
      ) m ON true
      LEFT JOIN LATERAL (
        SELECT sum(bytes_sent) AS bytes FROM file_transfers WHERE user_id = u.id AND started_at >= ${monthStartExpr}
      ) mt ON true`;
  }

  async list(query: ListUsersQuery): Promise<{ users: UserView[]; total: number; page: number; pageSize: number }> {
    const page = Math.max(1, Math.floor(query.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Math.floor(query.pageSize ?? 25)));
    const ms = await this.monthStartSql();
    const conditions = [sql`u.status <> 'deleted'`];
    if (query.status === 'active' || query.status === 'disabled') conditions.push(sql`u.status = ${query.status}`);
    const q = query.q ? normalizeUsername(query.q).slice(0, 64) : '';
    if (q) conditions.push(sql`u.username_normalized LIKE ${`%${q.replace(/[\\%_]/g, '\\$&')}%`} ESCAPE '\\'`);
    const where = sql.join(conditions, sql` AND `);
    const rows = await sql<UserRow>`${this.baseQuery(ms)} WHERE ${where} ORDER BY u.username_normalized LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`.execute(this.db);
    const total = await sql<{ n: number }>`SELECT count(*) AS n FROM users u WHERE ${where}`.execute(this.db);
    return { users: rows.rows.map(toView), total: Number(total.rows[0]?.n ?? 0), page, pageSize };
  }

  async get(id: string): Promise<UserView & { limits: UserLimits; activeSessions: number }> {
    const ms = await this.monthStartSql();
    const row = (await sql<UserRow>`${this.baseQuery(ms)} WHERE u.id = ${id} AND u.status <> 'deleted'`.execute(this.db)).rows[0];
    if (!row) throw new AppError('NOT_FOUND', 'That user does not exist.');
    const [limits, sessions] = await Promise.all([
      this.db.selectFrom('user_limits').selectAll().where('user_id', '=', id).executeTakeFirst(),
      this.db
        .selectFrom('sessions')
        .select(sql<number>`count(*)`.as('n'))
        .where('user_id', '=', id)
        .where('revoked_at', 'is', null)
        .where('expires_at', '>', new Date())
        .executeTakeFirstOrThrow(),
    ]);
    return {
      ...toView(row),
      limits: limits
        ? { dailyDownloads: limits.daily_downloads, monthlyDownloads: limits.monthly_downloads, monthlyTransferBytes: limits.monthly_transfer_bytes, maxConcurrentJobs: limits.max_concurrent_jobs }
        : NO_LIMITS,
      activeSessions: Number(sessions.n),
    };
  }

  async create(actorId: string, input: unknown): Promise<UserView> {
    const body = parse(createUserBody, input);
    const username = validateUsername(body.username);
    const password = validateNewPassword(body.password, username);
    const hash = await hashPassword(password);
    const id = randomUUID();
    try {
      await this.db.transaction().execute(async (trx) => {
        await trx
          .insertInto('users')
          .values({ id, username, username_normalized: normalizeUsername(username), password_hash: hash, role: 'user', status: 'active', created_by: actorId, password_changed_at: new Date() })
          .execute();
        await recordAudit(trx, { actorUserId: actorId, action: 'user.created', targetUserId: id, details: { role: 'user' } });
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError('CONFLICT', 'That username is already taken.');
      throw err;
    }
    return this.get(id);
  }

  async update(actorId: string, id: string, input: unknown): Promise<UserView> {
    const body = parse(updateUserBody, input);
    try {
      await this.db.transaction().execute(async (trx) => {
        const user = await this.lockUser(trx, id);
        if (body.username !== undefined) {
          const username = validateUsername(body.username);
          if (username !== user.username) {
            await trx.updateTable('users').set({ username, username_normalized: normalizeUsername(username), updated_at: new Date() }).where('id', '=', id).execute();
            await recordAudit(trx, { actorUserId: actorId, action: 'user.username_changed', targetUserId: id });
          }
        }
        if (body.role !== undefined && body.role !== user.role) {
          if (body.role === 'user') await this.assertNotLastAdmin(trx, actorId, user, 'demote');
          await trx.updateTable('users').set({ role: body.role, updated_at: new Date() }).where('id', '=', id).execute();
          // A role change ends existing sessions so the new permissions apply everywhere at once.
          await revokeUserSessions(trx, id, 'role-changed');
          await recordAudit(trx, { actorUserId: actorId, action: 'user.role_changed', targetUserId: id, details: { from: user.role, to: body.role } });
        }
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError('CONFLICT', 'That username is already taken.');
      throw err;
    }
    return this.get(id);
  }

  async resetPassword(actorId: string, id: string, input: unknown): Promise<void> {
    const { password: raw } = parse(passwordBody, input);
    const target = await this.db.selectFrom('users').select('username').where('id', '=', id).where('status', '<>', 'deleted').executeTakeFirst();
    if (!target) throw new AppError('NOT_FOUND', 'That user does not exist.');
    const password = validateNewPassword(raw, target.username);
    const hash = await hashPassword(password);
    await this.db.transaction().execute(async (trx) => {
      await this.lockUser(trx, id);
      await trx.updateTable('users').set({ password_hash: hash, password_changed_at: new Date(), updated_at: new Date() }).where('id', '=', id).execute();
      const revoked = await revokeUserSessions(trx, id, 'password-reset');
      await recordAudit(trx, { actorUserId: actorId, action: 'user.password_reset', targetUserId: id, details: { sessionsRevoked: revoked } });
    });
    await this.onAccessRevoked(id);
  }

  async setStatus(actorId: string, id: string, status: 'active' | 'disabled'): Promise<UserView> {
    await this.db.transaction().execute(async (trx) => {
      const user = await this.lockUser(trx, id);
      if (user.status === status) return;
      if (status === 'disabled') {
        await this.assertNotLastAdmin(trx, actorId, user, 'disable');
        await trx.updateTable('users').set({ status: 'disabled', disabled_at: new Date(), updated_at: new Date() }).where('id', '=', id).execute();
        const revoked = await revokeUserSessions(trx, id, 'disabled');
        await recordAudit(trx, { actorUserId: actorId, action: 'user.disabled', targetUserId: id, details: { sessionsRevoked: revoked } });
      } else {
        await trx.updateTable('users').set({ status: 'active', disabled_at: null, updated_at: new Date() }).where('id', '=', id).execute();
        await recordAudit(trx, { actorUserId: actorId, action: 'user.enabled', targetUserId: id });
      }
    });
    if (status === 'disabled') await this.onAccessRevoked(id);
    return this.get(id);
  }

  /**
   * Deletes an account: credentials, sessions, limits and the username are removed. An anonymous tombstone row
   * keeps the immutable id so that historical usage stays in the aggregate statistics as "Deleted user"; a new
   * account created with the same username gets a new id and never sees that history.
   */
  async delete(actorId: string, id: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const user = await this.lockUser(trx, id);
      await this.assertNotLastAdmin(trx, actorId, user, 'delete');
      await trx.deleteFrom('sessions').where('user_id', '=', id).execute();
      await trx.deleteFrom('user_limits').where('user_id', '=', id).execute();
      await trx
        .updateTable('users')
        .set({
          status: 'deleted',
          username: null,
          username_normalized: null,
          password_hash: null,
          role: 'user',
          deleted_at: new Date(),
          updated_at: new Date(),
          last_login_at: null,
          password_changed_at: null,
          disabled_at: null,
        })
        .where('id', '=', id)
        .execute();
      await recordAudit(trx, { actorUserId: actorId, action: 'user.deleted', targetUserId: id });
    });
    await this.onAccessRevoked(id);
  }

  async revokeSessions(actorId: string, id: string, keepSessionId?: string): Promise<number> {
    const revoked = await this.db.transaction().execute(async (trx) => {
      await this.lockUser(trx, id);
      const n = await revokeUserSessions(trx, id, 'revoked-by-admin', keepSessionId);
      await recordAudit(trx, { actorUserId: actorId, action: 'user.sessions_revoked', targetUserId: id, details: { sessionsRevoked: n } });
      return n;
    });
    return revoked;
  }

  async setLimits(actorId: string, id: string, input: unknown): Promise<UserLimits> {
    const l = parse(limitsBody, input);
    await this.db.transaction().execute(async (trx) => {
      await this.lockUser(trx, id);
      const values = {
        daily_downloads: l.dailyDownloads,
        monthly_downloads: l.monthlyDownloads,
        monthly_transfer_bytes: l.monthlyTransferBytes,
        max_concurrent_jobs: l.maxConcurrentJobs,
        updated_at: new Date(),
        updated_by: actorId,
      };
      if (Object.values(l).every((v) => v === null)) await trx.deleteFrom('user_limits').where('user_id', '=', id).execute();
      else await trx.insertInto('user_limits').values({ user_id: id, ...values }).onConflict((oc) => oc.column('user_id').doUpdateSet(values)).execute();
      await recordAudit(trx, { actorUserId: actorId, action: 'user.limits_changed', targetUserId: id, details: l });
    });
    return (await this.get(id)).limits;
  }

  private async lockUser(trx: Kysely<Database>, id: string) {
    const user = await trx.selectFrom('users').select(['id', 'username', 'role', 'status']).where('id', '=', id).where('status', '<>', 'deleted').forUpdate().executeTakeFirst();
    if (!user) throw new AppError('NOT_FOUND', 'That user does not exist.');
    return user;
  }

  /**
   * An administrator cannot remove their own access (avoids accidental lock-out), and the last active
   * administrator can never be disabled, demoted or deleted. The active administrator rows are locked first,
   * so two concurrent requests cannot each remove a different "second-to-last" administrator.
   */
  private async assertNotLastAdmin(trx: Kysely<Database>, actorId: string, user: { id: string; role: Role; status: UserStatus }, action: 'disable' | 'demote' | 'delete') {
    if (user.id === actorId) {
      throw new AppError('FORBIDDEN', `You cannot ${action} your own account. Ask another administrator to do it.`);
    }
    if (user.role !== 'admin' || user.status !== 'active') return;
    const admins = await trx.selectFrom('users').select('id').where('role', '=', 'admin').where('status', '=', 'active').forUpdate().execute();
    if (admins.length <= 1) throw new AppError('FORBIDDEN', `The last active administrator cannot be ${action === 'demote' ? 'demoted' : action === 'disable' ? 'disabled' : 'deleted'}.`);
  }
}
