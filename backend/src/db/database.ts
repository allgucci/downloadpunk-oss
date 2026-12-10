import { Kysely, PostgresDialect, type ColumnType, type Generated } from 'kysely';
import { Migrator, type Migration, type MigrationProvider } from 'kysely/migration';
import pg from 'pg';
import * as m0001 from './migrations/0001_initial.js';

// bigint (int8) and numeric (sum/avg results) arrive as strings by default. All our values (byte counts,
// durations) are far below 2^53, so plain numbers are safe and much easier to work with.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;

export type Role = 'admin' | 'user';
export type UserStatus = 'active' | 'disabled' | 'deleted';
export type SessionKind = 'app' | 'admin';
export type DbJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
export type TransferPurpose = 'download' | 'share-preload' | 'preview' | 'unknown';

export interface UsersTable {
  id: string;
  username: string | null;
  username_normalized: string | null;
  password_hash: string | null;
  role: Role;
  status: UserStatus;
  created_at: Timestamp;
  updated_at: Timestamp;
  created_by: string | null;
  last_login_at: Timestamp | null;
  last_activity_at: Timestamp | null;
  password_changed_at: Timestamp | null;
  disabled_at: Timestamp | null;
  deleted_at: Timestamp | null;
}

export interface SessionsTable {
  id: string;
  user_id: string;
  token_hash: Buffer;
  kind: SessionKind;
  created_at: Timestamp;
  expires_at: Timestamp;
  last_seen_at: Timestamp;
  revoked_at: Timestamp | null;
  revoked_reason: string | null;
}

export interface UserLimitsTable {
  user_id: string;
  daily_downloads: number | null;
  monthly_downloads: number | null;
  monthly_transfer_bytes: number | null;
  max_concurrent_jobs: number | null;
  updated_at: Timestamp;
  updated_by: string | null;
}

export interface DownloadJobsTable {
  id: string;
  user_id: string;
  platform: string;
  status: DbJobStatus;
  failure_code: string | null;
  requested_at: Timestamp;
  started_at: Timestamp | null;
  completed_at: Timestamp | null;
  processing_ms: number | null;
  width: number | null;
  height: number | null;
  duration_sec: number | null;
  output_bytes: number | null;
  source_bytes: number | null;
  video_codec: string | null;
  audio_codec: string | null;
  audio_present: boolean | null;
  reencoded: boolean | null;
  first_delivered_at: Timestamp | null;
}

export interface FileTransfersTable {
  id: string;
  job_id: string;
  user_id: string;
  session_id: string | null;
  started_at: Timestamp;
  ended_at: Timestamp;
  http_status: number;
  range_start: number | null;
  range_end: number | null;
  file_bytes: number;
  bytes_sent: number;
  outcome: 'complete' | 'interrupted';
  full_file: boolean;
  is_repeat: ColumnType<boolean, boolean | undefined, boolean>;
  purpose: TransferPurpose;
}

export interface AuditEventsTable {
  id: Generated<number>;
  occurred_at: Timestamp;
  actor_user_id: string | null;
  action: string;
  target_user_id: string | null;
  details: ColumnType<Record<string, unknown>, string | undefined, string>;
}

export interface AppSettingsTable {
  key: string;
  value: ColumnType<unknown, string, string>;
  updated_at: Timestamp;
  updated_by: string | null;
}

export interface UserUsageSummaryView {
  user_id: string;
  succeeded: number;
  failed: number;
  output_bytes: number;
  processing_ms: number;
  bytes_sent: number;
  transfers: number;
  last_download_activity_at: Date | null;
}

export interface Database {
  users: UsersTable;
  sessions: SessionsTable;
  user_limits: UserLimitsTable;
  download_jobs: DownloadJobsTable;
  file_transfers: FileTransfersTable;
  audit_events: AuditEventsTable;
  app_settings: AppSettingsTable;
  user_usage_summary: UserUsageSummaryView;
}

export type Db = Kysely<Database>;

/** Migrations are compiled into the application (no runtime directory scanning). Append only; never edit. */
const MIGRATIONS: Record<string, Migration> = {
  '0001_initial': m0001,
};

class StaticMigrationProvider implements MigrationProvider {
  async getMigrations(): Promise<Record<string, Migration>> {
    return MIGRATIONS;
  }
}

export function createDb(connectionString: string, opts: { max?: number } = {}): Db {
  const pool = new pg.Pool({
    connectionString,
    max: opts.max ?? 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: 'downloadpunk-api',
  });
  pool.on('error', (err) => console.error('PostgreSQL pool error:', err.message));
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

/**
 * Applies pending migrations. Kysely takes a database lock first (concurrent deployments wait), runs each
 * migration in its own transaction, and refuses to run when the database contains migrations this build does
 * not know about (e.g. an older build deployed over a newer schema) instead of guessing.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function migrateToLatest(db: Kysely<any>): Promise<string[]> {
  const migrator = new Migrator({ db, provider: new StaticMigrationProvider(), migrationTableName: 'schema_migrations', migrationLockTableName: 'schema_migrations_lock' });
  const { error, results } = await migrator.migrateToLatest();
  const failed = results?.find((r) => r.status === 'Error');
  if (error || failed) {
    const msg = error instanceof Error ? error.message : String(error ?? `migration ${failed?.migrationName} failed`);
    throw new Error(`Database migration failed: ${msg}`);
  }
  return (results ?? []).filter((r) => r.status === 'Success').map((r) => r.migrationName);
}

export const MIGRATION_NAMES = Object.keys(MIGRATIONS);
