/**
 * Emergency administrator maintenance, run against the database directly (normally not needed: the first
 * administrator is created by ADMIN_BOOTSTRAP_* variables, and administrators manage everything in /admin).
 *
 *   DATABASE_URL=postgresql://… npm run admin -- list-admins
 *   DATABASE_URL=postgresql://… npm run admin -- reset-password <username>     # asks for the new password
 *   docker compose run --rm api node dist/cli/admin.js reset-password <username>   # inside the Docker image
 *
 * reset-password revokes all of that account's sessions and is recorded in the audit log. The password is read
 * from a hidden prompt (or stdin) and is never printed or logged.
 */
import { revokeUserSessions } from '../auth/authService.js';
import { hashPassword, normalizeUsername, validateNewPassword } from '../auth/passwords.js';
import { recordAudit } from '../audit.js';
import { createDb, migrateToLatest } from '../db/database.js';
import { readSecret } from './prompt.js';

const [command, username] = process.argv.slice(2);
const url = process.env.DATABASE_URL;
if (!url || !command) {
  console.error('Usage: DATABASE_URL=… npm run admin -- list-admins | reset-password <username>');
  process.exit(1);
}
const db = createDb(url, { max: 2 });
try {
  await migrateToLatest(db);
  if (command === 'list-admins') {
    const rows = await db.selectFrom('users').select(['username', 'status', 'last_login_at']).where('role', '=', 'admin').where('status', '<>', 'deleted').execute();
    for (const r of rows) console.log(`${r.username}\t${r.status}\tlast login: ${r.last_login_at?.toISOString() ?? 'never'}`);
    if (rows.length === 0) console.log('(no administrators)');
  } else if (command === 'reset-password' && username) {
    const user = await db.selectFrom('users').select(['id', 'username']).where('username_normalized', '=', normalizeUsername(username)).where('status', '<>', 'deleted').executeTakeFirst();
    if (!user) throw new Error('No such account.');
    const password = validateNewPassword(await readSecret('New password: '), user.username);
    if (process.stdin.isTTY && (await readSecret('Repeat new password: ')) !== password) throw new Error('The passwords do not match.');
    const hash = await hashPassword(password);
    await db.transaction().execute(async (trx) => {
      await trx.updateTable('users').set({ password_hash: hash, password_changed_at: new Date(), updated_at: new Date() }).where('id', '=', user.id).execute();
      await revokeUserSessions(trx, user.id, 'password-reset-cli');
      await recordAudit(trx, { actorUserId: null, action: 'user.password_reset', targetUserId: user.id, details: { via: 'cli' } });
    });
    console.log(`Password updated for ${user.username}; all of its sessions were signed out.`);
  } else {
    throw new Error('Unknown command.');
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
