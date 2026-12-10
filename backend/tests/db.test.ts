import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../src/auth/passwords.js';
import { bootstrapAdmin } from '../src/bootstrap.js';
import { createDb, migrateToLatest, MIGRATION_NAMES } from '../src/db/database.js';
import { createTestDatabase, seedUser } from './helpers.js';

const quiet = { info: () => undefined, warn: () => undefined };

describe('database migrations', () => {
  it('creates the full schema on an empty database', async () => {
    const { db } = await createTestDatabase({ empty: true });
    expect(await migrateToLatest(db)).toEqual(MIGRATION_NAMES);
    const tables = await sql<{ table_name: string }>`
      SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`.execute(db);
    expect(tables.rows.map((r) => r.table_name)).toEqual([
      'app_settings',
      'audit_events',
      'download_jobs',
      'file_transfers',
      'roles',
      'schema_migrations',
      'schema_migrations_lock',
      'sessions',
      'user_limits',
      'user_usage_summary',
      'users',
    ]);
    const roles = await db.selectFrom('roles' as never).selectAll().execute();
    expect(roles).toHaveLength(2);
  });

  it('is idempotent and never erases existing records when run again (application update)', async () => {
    const { db, url } = await createTestDatabase({ empty: true });
    await migrateToLatest(db);
    const user = await seedUser(db, 'keeper');
    await db.insertInto('download_jobs').values({ id: randomUUID(), user_id: user.id, platform: 'x', status: 'succeeded', completed_at: new Date(), output_bytes: 5 }).execute();
    expect(await migrateToLatest(db)).toEqual([]);
    // A new process (new pool) sees the same data: it persists.
    const again = createDb(url, { max: 1 });
    try {
      expect(await migrateToLatest(again)).toEqual([]);
      expect(await again.selectFrom('users').select('username').execute()).toEqual([{ username: 'keeper' }]);
      expect(await again.selectFrom('download_jobs').select('output_bytes').execute()).toEqual([{ output_bytes: 5 }]);
    } finally {
      await again.destroy();
    }
  });

  it('concurrent deployments apply each migration exactly once (migration lock)', async () => {
    const { db, url } = await createTestDatabase({ empty: true });
    const others = [createDb(url, { max: 1 }), createDb(url, { max: 1 }), createDb(url, { max: 1 })];
    try {
      const results = await Promise.all([db, ...others].map((d) => migrateToLatest(d)));
      expect(results.flat()).toEqual(MIGRATION_NAMES);
      const applied = await sql<{ name: string }>`SELECT name FROM schema_migrations`.execute(db);
      expect(applied.rows.map((r) => r.name)).toEqual(MIGRATION_NAMES);
    } finally {
      await Promise.all(others.map((d) => d.destroy()));
    }
  });

  it('refuses to run an older build against a database with unknown newer migrations', async () => {
    const { db } = await createTestDatabase();
    await sql`INSERT INTO schema_migrations (name, timestamp) VALUES ('9999_future', now())`.execute(db);
    await expect(migrateToLatest(db)).rejects.toThrow(/migration/i);
    // Nothing was dropped.
    expect(await db.selectFrom('users').select('id').execute()).toEqual([]);
  });

  it('database constraints protect integrity', async () => {
    const { db } = await createTestDatabase();
    const u = await seedUser(db, 'Integrity');
    // Case-insensitive uniqueness is enforced by the database itself.
    await expect(seedUser(db, 'INTEGRITY')).rejects.toThrow();
    // A deleted account cannot keep credentials.
    await expect(db.updateTable('users').set({ status: 'deleted', deleted_at: new Date() }).where('id', '=', u.id).execute()).rejects.toThrow(/users_deleted_has_no_identity/);
    await expect(db.insertInto('download_jobs').values({ id: randomUUID(), user_id: u.id, platform: 'youtube', status: 'queued' }).execute()).rejects.toThrow(/check/i);
    await expect(db.insertInto('download_jobs').values({ id: randomUUID(), user_id: randomUUID(), platform: 'x', status: 'queued' }).execute()).rejects.toThrow(/foreign key/i);
    await expect(db.updateTable('users').set({ role: 'superuser' as never }).where('id', '=', u.id).execute()).rejects.toThrow(/foreign key/i);
  });
});

describe('administrator bootstrap', () => {
  it('creates the first administrator once and never resets it on later starts', async () => {
    const { db } = await createTestDatabase();
    const hash = await hashPassword('initial admin passphrase');
    expect(await bootstrapAdmin(db, {}, quiet)).toBe('not-configured');
    expect(await bootstrapAdmin(db, { username: 'Owner', passwordHash: hash }, quiet)).toBe('created');
    const admin = await db.selectFrom('users').selectAll().executeTakeFirstOrThrow();
    expect(admin).toMatchObject({ username: 'Owner', role: 'admin', status: 'active' });
    expect(await verifyPassword(admin.password_hash!, 'initial admin passphrase')).toBe(true);

    // The administrator changes their password; a restart with the same (or different) variables changes nothing.
    const changed = await hashPassword('changed admin passphrase');
    await db.updateTable('users').set({ password_hash: changed }).where('id', '=', admin.id).execute();
    const other = await hashPassword('some other passphrase');
    expect(await bootstrapAdmin(db, { username: 'Owner', passwordHash: hash }, quiet)).toBe('exists');
    expect(await bootstrapAdmin(db, { username: 'Mallory', passwordHash: other }, quiet)).toBe('exists');
    const rows = await db.selectFrom('users').select(['username', 'password_hash']).execute();
    expect(rows).toEqual([{ username: 'Owner', password_hash: changed }]);
    const audit = await db.selectFrom('audit_events').select('action').execute();
    expect(audit).toEqual([{ action: 'admin.bootstrap' }]);
  });

  it('requires an Argon2id hash (never a plaintext password) and never takes over an existing account', async () => {
    const { db } = await createTestDatabase();
    await expect(bootstrapAdmin(db, { username: 'admin', passwordHash: 'my plaintext password' }, quiet)).rejects.toThrow(/Argon2id/);
    await seedUser(db, 'alice');
    await expect(bootstrapAdmin(db, { username: 'ALICE', passwordHash: await hashPassword('takeover passphrase') }, quiet)).rejects.toThrow(/existing account/);
    const alice = await db.selectFrom('users').select('role').executeTakeFirstOrThrow();
    expect(alice.role).toBe('user');
  });

  it('two instances starting at once create exactly one administrator', async () => {
    const { db, url } = await createTestDatabase();
    const hash = await hashPassword('initial admin passphrase');
    const second = createDb(url, { max: 1 });
    try {
      const results = await Promise.all([bootstrapAdmin(db, { username: 'Owner', passwordHash: hash }, quiet), bootstrapAdmin(second, { username: 'Owner', passwordHash: hash }, quiet)]);
      expect(results.sort()).toEqual(['created', 'exists']);
      expect(await db.selectFrom('users').select('id').execute()).toHaveLength(1);
    } finally {
      await second.destroy();
    }
  });
});
