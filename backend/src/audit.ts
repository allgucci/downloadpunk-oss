import type { Kysely } from 'kysely';
import type { Database } from './db/database.js';

export type AuditAction =
  | 'admin.bootstrap'
  | 'admin.login'
  | 'admin.login_failed'
  | 'admin.logout'
  | 'admin.password_changed'
  | 'user.created'
  | 'user.username_changed'
  | 'user.role_changed'
  | 'user.password_reset'
  | 'user.disabled'
  | 'user.enabled'
  | 'user.deleted'
  | 'user.sessions_revoked'
  | 'user.limits_changed'
  | 'settings.changed';

/**
 * Records an administrator action. `details` must never contain passwords, hashes, tokens, cookies or secrets:
 * only field names and non-sensitive values (e.g. limit numbers). Usernames are not copied into the log; the
 * target is referenced by its immutable id, so deleting an account also removes its name from the audit view.
 */
export async function recordAudit(
  db: Kysely<Database>,
  event: { actorUserId: string | null; action: AuditAction; targetUserId?: string | null; details?: Record<string, unknown> },
): Promise<void> {
  await db
    .insertInto('audit_events')
    .values({
      actor_user_id: event.actorUserId,
      action: event.action,
      target_user_id: event.targetUserId ?? null,
      details: JSON.stringify(event.details ?? {}),
    })
    .execute();
}
