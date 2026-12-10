import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { recordAudit } from './audit.js';
import { isArgon2idHash, normalizeUsername, validateUsername } from './auth/passwords.js';
import type { Db } from './db/database.js';

export type BootstrapResult = 'created' | 'exists' | 'not-configured';

/** Arbitrary constant for the transaction-scoped advisory lock that serialises concurrent bootstraps. */
const BOOTSTRAP_LOCK = 724_031_966;

/**
 * One-time creation of the first administrator from ADMIN_BOOTSTRAP_USERNAME and ADMIN_BOOTSTRAP_PASSWORD_HASH
 * (an Argon2id hash generated locally with `npm run hash-password`; the plaintext password is never configured anywhere).
 *
 * - Idempotent: once ANY active administrator exists, the variables are ignored on every later start, so a
 *   restart can never reset or overwrite an administrator's password.
 * - Never takes over an existing account: if the username already belongs to a standard user, it refuses.
 * - Runs under an advisory lock inside a transaction, so two instances starting together create one account.
 */
export async function bootstrapAdmin(
  db: Db,
  vars: { username?: string; passwordHash?: string },
  logger: Pick<Console, 'info' | 'warn'> = console,
): Promise<BootstrapResult> {
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(${BOOTSTRAP_LOCK})`.execute(trx);
    const admin = await trx.selectFrom('users').select('id').where('role', '=', 'admin').where('status', '=', 'active').limit(1).executeTakeFirst();
    if (admin) {
      if (vars.username || vars.passwordHash) {
        logger.warn('ADMIN_BOOTSTRAP_* variables are set but an administrator already exists: they were ignored. You can remove them from your configuration.');
      }
      return 'exists';
    }
    if (!vars.username || !vars.passwordHash) return 'not-configured';

    const username = validateUsername(vars.username);
    if (!isArgon2idHash(vars.passwordHash)) {
      throw new Error('ADMIN_BOOTSTRAP_PASSWORD_HASH must be an Argon2id hash generated with `npm run hash-password` (it starts with $argon2id$).');
    }
    const taken = await trx.selectFrom('users').select('id').where('username_normalized', '=', normalizeUsername(username)).executeTakeFirst();
    if (taken) {
      throw new Error(`ADMIN_BOOTSTRAP_USERNAME "${username}" already belongs to an existing account; choose another username (existing accounts are never taken over).`);
    }
    const id = randomUUID();
    await trx
      .insertInto('users')
      .values({ id, username, username_normalized: normalizeUsername(username), password_hash: vars.passwordHash, role: 'admin', status: 'active', password_changed_at: new Date() })
      .execute();
    await recordAudit(trx, { actorUserId: null, action: 'admin.bootstrap', targetUserId: id });
    logger.info(`Created the first administrator account "${username}" from ADMIN_BOOTSTRAP_* variables. You can now remove those variables from your configuration.`);
    return 'created';
  });
}
