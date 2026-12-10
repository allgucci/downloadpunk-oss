import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import { recordAudit } from '../audit.js';
import type { Database, Db, Role, SessionKind } from '../db/database.js';
import { AppError } from '../errors.js';
import { hashToken, looksLikeSessionToken, newSessionToken } from './crypto.js';
import { hashPassword, needsRehash, normalizeUsername, PASSWORD_MAX, validateNewPassword, verifyDummy, verifyPassword } from './passwords.js';

export interface AuthUser {
  id: string;
  username: string;
  role: Role;
}

export interface AuthContext {
  sessionId: string;
  kind: SessionKind;
  expiresAt: Date;
  user: AuthUser;
}

export interface AuthServiceOptions {
  appSessionTtlMs: number;
  adminSessionTtlMs: number;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

const LOGIN_FAILED = 'Incorrect username or password.';
const TOUCH_INTERVAL_MS = 5 * 60_000;

export class AuthService {
  private readonly logger: Pick<Console, 'info' | 'warn' | 'error'>;
  constructor(
    private readonly db: Db,
    private readonly opts: AuthServiceOptions,
  ) {
    this.logger = opts.logger ?? console;
  }

  /**
   * Username + password login. Every failure path costs one Argon2 verification and returns the same message,
   * so responses do not reveal whether a username exists. A disabled account is only reported as disabled when
   * the correct password was supplied. A new random session token is always issued (no session fixation: the
   * server never accepts a client-chosen session identifier).
   */
  async login(usernameRaw: string, password: string, kind: SessionKind): Promise<{ token: string; expiresAt: number; user: AuthUser }> {
    const normalized = normalizeUsername(usernameRaw);
    const user =
      normalized.length > 0 && normalized.length <= 64 && password.length <= PASSWORD_MAX * 4
        ? await this.db
            .selectFrom('users')
            .select(['id', 'username', 'password_hash', 'role', 'status'])
            .where('username_normalized', '=', normalized)
            .where('status', '<>', 'deleted')
            .executeTakeFirst()
        : undefined;

    let ok = false;
    if (user?.password_hash) ok = await verifyPassword(user.password_hash, password);
    else await verifyDummy(password);

    if (!user || !ok) {
      if (kind === 'admin') await recordAudit(this.db, { actorUserId: null, action: 'admin.login_failed', targetUserId: user?.id ?? null, details: { reason: 'credentials' } });
      await new Promise((r) => setTimeout(r, 250));
      throw new AppError('UNAUTHORIZED', LOGIN_FAILED);
    }
    if (user.status !== 'active') {
      if (kind === 'admin') await recordAudit(this.db, { actorUserId: null, action: 'admin.login_failed', targetUserId: user.id, details: { reason: 'disabled' } });
      throw new AppError('ACCOUNT_DISABLED', 'This account has been disabled. Contact the administrator.');
    }
    if (kind === 'admin' && user.role !== 'admin') {
      // A standard user with a valid password is told nothing more than a wrong password would tell them.
      await recordAudit(this.db, { actorUserId: null, action: 'admin.login_failed', targetUserId: user.id, details: { reason: 'not-admin' } });
      throw new AppError('UNAUTHORIZED', LOGIN_FAILED);
    }

    const token = newSessionToken(kind);
    const now = Date.now();
    const expiresAt = new Date(now + (kind === 'admin' ? this.opts.adminSessionTtlMs : this.opts.appSessionTtlMs));
    const sessionId = randomUUID();
    const rehash = needsRehash(user.password_hash!) ? await hashPassword(password) : undefined;
    await this.db.transaction().execute(async (trx) => {
      await trx.insertInto('sessions').values({ id: sessionId, user_id: user.id, token_hash: hashToken(token), kind, expires_at: expiresAt }).execute();
      await trx
        .updateTable('users')
        .set({ last_login_at: new Date(now), ...(rehash ? { password_hash: rehash } : {}) })
        .where('id', '=', user.id)
        .execute();
      if (kind === 'admin') await recordAudit(trx, { actorUserId: user.id, action: 'admin.login', targetUserId: user.id });
    });
    return { token, expiresAt: expiresAt.getTime(), user: { id: user.id, username: user.username!, role: user.role } };
  }

  /** Resolves a bearer token. Checked against the database on every request: revocation is immediate. */
  async authenticate(token: string | undefined, kind: SessionKind): Promise<AuthContext | null> {
    if (!looksLikeSessionToken(kind, token)) return null;
    const row = await this.activeSessionQuery(this.db).where('s.token_hash', '=', hashToken(token)).where('s.kind', '=', kind).executeTakeFirst();
    return row ? this.toContext(row) : null;
  }

  /** Resolves a session by id (download tokens carry the id of the session that requested them). */
  async sessionById(sessionId: string): Promise<AuthContext | null> {
    const row = await this.activeSessionQuery(this.db).where('s.id', '=', sessionId).executeTakeFirst();
    return row ? this.toContext(row) : null;
  }

  async logout(ctx: AuthContext): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx.updateTable('sessions').set({ revoked_at: new Date(), revoked_reason: 'logout' }).where('id', '=', ctx.sessionId).where('revoked_at', 'is', null).execute();
      if (ctx.kind === 'admin') await recordAudit(trx, { actorUserId: ctx.user.id, action: 'admin.logout', targetUserId: ctx.user.id });
    });
  }

  /** An administrator changes their own password; all of their other sessions are revoked. */
  async changeOwnPassword(ctx: AuthContext, current: string, next: string): Promise<void> {
    const row = await this.db.selectFrom('users').select(['password_hash', 'username']).where('id', '=', ctx.user.id).executeTakeFirst();
    if (!row?.password_hash || !(await verifyPassword(row.password_hash, current))) {
      throw new AppError('INVALID_INPUT', 'The current password is incorrect.');
    }
    const password = validateNewPassword(next, row.username);
    const hash = await hashPassword(password);
    await this.db.transaction().execute(async (trx) => {
      await trx.updateTable('users').set({ password_hash: hash, password_changed_at: new Date(), updated_at: new Date() }).where('id', '=', ctx.user.id).execute();
      await revokeUserSessions(trx, ctx.user.id, 'password-changed', ctx.sessionId);
      await recordAudit(trx, { actorUserId: ctx.user.id, action: 'admin.password_changed', targetUserId: ctx.user.id });
    });
  }

  /** Deletes long-dead session rows (expired or revoked more than 7 days ago). */
  async cleanup(now = Date.now()): Promise<number> {
    const cutoff = new Date(now - 7 * 24 * 60 * 60_000);
    const res = await this.db
      .deleteFrom('sessions')
      .where((eb) => eb.or([eb('expires_at', '<', cutoff), eb('revoked_at', '<', cutoff)]))
      .executeTakeFirst();
    return Number(res.numDeletedRows ?? 0);
  }

  private activeSessionQuery(db: Kysely<Database>) {
    return db
      .selectFrom('sessions as s')
      .innerJoin('users as u', 'u.id', 's.user_id')
      .select(['s.id as sessionId', 's.kind', 's.expires_at', 's.last_seen_at', 'u.id as userId', 'u.username', 'u.role'])
      .where('s.revoked_at', 'is', null)
      .where('s.expires_at', '>', new Date())
      .where('u.status', '=', 'active');
  }

  private toContext(row: { sessionId: string; kind: SessionKind; expires_at: Date; last_seen_at: Date; userId: string; username: string | null; role: Role }): AuthContext {
    if (Date.now() - row.last_seen_at.getTime() > TOUCH_INTERVAL_MS) {
      void this.db
        .updateTable('sessions')
        .set({ last_seen_at: new Date() })
        .where('id', '=', row.sessionId)
        .execute()
        .catch((err: unknown) => this.logger.warn('Could not update session activity:', (err as Error).message));
    }
    return { sessionId: row.sessionId, kind: row.kind, expiresAt: row.expires_at, user: { id: row.userId, username: row.username ?? '', role: row.role } };
  }
}

/** Revokes every live session of a user (optionally keeping one, e.g. the administrator's current session). */
export async function revokeUserSessions(db: Kysely<Database>, userId: string, reason: string, exceptSessionId?: string): Promise<number> {
  let q = db.updateTable('sessions').set({ revoked_at: new Date(), revoked_reason: reason }).where('user_id', '=', userId).where('revoked_at', 'is', null);
  if (exceptSessionId) q = q.where('id', '<>', exceptSessionId);
  const res = await q.executeTakeFirst();
  return Number(res.numUpdatedRows ?? 0);
}
