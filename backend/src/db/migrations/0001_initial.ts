/* eslint-disable @typescript-eslint/no-explicit-any */
import { sql, type Kysely } from 'kysely';

/**
 * Initial multi-user schema. Migrations only ever ADD structure; existing rows are never deleted or rewritten
 * by an application update. Each migration runs inside a transaction (PostgreSQL has transactional DDL), under
 * Kysely's migration lock, so a failed or concurrent deployment cannot leave a half-applied schema.
 *
 * Downloaded videos are NEVER stored here: only accounts, sessions and technical usage metadata.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    CREATE TABLE roles (
      name text PRIMARY KEY,
      description text NOT NULL
    )`.execute(db);
  await sql`INSERT INTO roles (name, description) VALUES ('admin', 'Administrator'), ('user', 'Standard user')`.execute(db);

  // Users are never hard-deleted: deleting an account removes its credentials and personal details and leaves an
  // anonymous tombstone row, so aggregate statistics stay correct and a new account with the same username gets
  // a new immutable id (it can never inherit the deleted account's history).
  await sql`
    CREATE TABLE users (
      id uuid PRIMARY KEY,
      username text,
      username_normalized text,
      password_hash text,
      role text NOT NULL DEFAULT 'user' REFERENCES roles (name),
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'deleted')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      created_by uuid REFERENCES users (id) ON DELETE SET NULL,
      last_login_at timestamptz,
      last_activity_at timestamptz,
      password_changed_at timestamptz,
      disabled_at timestamptz,
      deleted_at timestamptz,
      CONSTRAINT users_deleted_has_no_identity CHECK (
        (status = 'deleted' AND username IS NULL AND username_normalized IS NULL AND password_hash IS NULL AND deleted_at IS NOT NULL)
        OR (status <> 'deleted' AND username IS NOT NULL AND password_hash IS NOT NULL AND username_normalized = lower(username))
      ),
      CONSTRAINT users_username_length CHECK (username IS NULL OR char_length(username) BETWEEN 3 AND 32)
    )`.execute(db);
  // Case-insensitive uniqueness among existing (non-deleted) accounts.
  await sql`CREATE UNIQUE INDEX users_username_normalized_key ON users (username_normalized) WHERE username_normalized IS NOT NULL`.execute(db);
  await sql`CREATE INDEX users_status_idx ON users (status)`.execute(db);
  await sql`CREATE INDEX users_role_status_idx ON users (role, status)`.execute(db);

  // Opaque session tokens: only a SHA-256 hash is stored, so a database leak does not reveal usable tokens.
  await sql`
    CREATE TABLE sessions (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      token_hash bytea NOT NULL UNIQUE,
      kind text NOT NULL CHECK (kind IN ('app', 'admin')),
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      last_seen_at timestamptz NOT NULL DEFAULT now(),
      revoked_at timestamptz,
      revoked_reason text
    )`.execute(db);
  await sql`CREATE INDEX sessions_user_active_idx ON sessions (user_id) WHERE revoked_at IS NULL`.execute(db);
  await sql`CREATE INDEX sessions_expires_idx ON sessions (expires_at)`.execute(db);

  // Optional per-user quotas. NULL = no user-specific limit (global limits always apply).
  await sql`
    CREATE TABLE user_limits (
      user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
      daily_downloads integer CHECK (daily_downloads IS NULL OR daily_downloads > 0),
      monthly_downloads integer CHECK (monthly_downloads IS NULL OR monthly_downloads > 0),
      monthly_transfer_bytes bigint CHECK (monthly_transfer_bytes IS NULL OR monthly_transfer_bytes > 0),
      max_concurrent_jobs integer CHECK (max_concurrent_jobs IS NULL OR max_concurrent_jobs > 0),
      updated_at timestamptz NOT NULL DEFAULT now(),
      updated_by uuid REFERENCES users (id) ON DELETE SET NULL
    )`.execute(db);

  // One row per download job, keyed by the server-generated job id. No URLs, titles or signed media URLs.
  await sql`
    CREATE TABLE download_jobs (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES users (id),
      platform text NOT NULL CHECK (platform IN ('tiktok', 'instagram', 'facebook', 'x')),
      status text NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted')),
      failure_code text,
      requested_at timestamptz NOT NULL DEFAULT now(),
      started_at timestamptz,
      completed_at timestamptz,
      processing_ms integer CHECK (processing_ms IS NULL OR processing_ms >= 0),
      width integer,
      height integer,
      duration_sec double precision,
      output_bytes bigint CHECK (output_bytes IS NULL OR output_bytes >= 0),
      source_bytes bigint CHECK (source_bytes IS NULL OR source_bytes >= 0),
      video_codec text,
      audio_codec text,
      audio_present boolean,
      reencoded boolean,
      first_delivered_at timestamptz,
      CONSTRAINT download_jobs_terminal_completed CHECK (status IN ('queued', 'running') OR completed_at IS NOT NULL)
    )`.execute(db);
  await sql`CREATE INDEX download_jobs_user_requested_idx ON download_jobs (user_id, requested_at DESC)`.execute(db);
  await sql`CREATE INDEX download_jobs_requested_idx ON download_jobs (requested_at DESC)`.execute(db);
  await sql`CREATE INDEX download_jobs_active_idx ON download_jobs (user_id) WHERE status IN ('queued', 'running')`.execute(db);
  await sql`CREATE INDEX download_jobs_platform_requested_idx ON download_jobs (platform, requested_at DESC)`.execute(db);

  // One row per HTTP response that carried video payload. The id is generated by the server for each request
  // and inserted with ON CONFLICT DO NOTHING, so an event can never be counted twice.
  await sql`
    CREATE TABLE file_transfers (
      id uuid PRIMARY KEY,
      job_id uuid NOT NULL REFERENCES download_jobs (id),
      user_id uuid NOT NULL REFERENCES users (id),
      session_id uuid REFERENCES sessions (id) ON DELETE SET NULL,
      started_at timestamptz NOT NULL,
      ended_at timestamptz NOT NULL,
      http_status integer NOT NULL,
      range_start bigint,
      range_end bigint,
      file_bytes bigint NOT NULL CHECK (file_bytes >= 0),
      bytes_sent bigint NOT NULL CHECK (bytes_sent >= 0),
      outcome text NOT NULL CHECK (outcome IN ('complete', 'interrupted')),
      full_file boolean NOT NULL,
      is_repeat boolean NOT NULL DEFAULT false,
      purpose text NOT NULL CHECK (purpose IN ('download', 'share-preload', 'preview', 'unknown'))
    )`.execute(db);
  await sql`CREATE INDEX file_transfers_user_started_idx ON file_transfers (user_id, started_at DESC)`.execute(db);
  await sql`CREATE INDEX file_transfers_started_idx ON file_transfers (started_at DESC)`.execute(db);
  await sql`CREATE INDEX file_transfers_job_idx ON file_transfers (job_id)`.execute(db);

  await sql`
    CREATE TABLE audit_events (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      occurred_at timestamptz NOT NULL DEFAULT now(),
      actor_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
      action text NOT NULL,
      target_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
      details jsonb NOT NULL DEFAULT '{}'::jsonb
    )`.execute(db);
  await sql`CREATE INDEX audit_events_occurred_idx ON audit_events (occurred_at DESC)`.execute(db);
  await sql`CREATE INDEX audit_events_target_idx ON audit_events (target_user_id, occurred_at DESC)`.execute(db);

  await sql`
    CREATE TABLE app_settings (
      key text PRIMARY KEY,
      value jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      updated_by uuid REFERENCES users (id) ON DELETE SET NULL
    )`.execute(db);

  // Per-user lifetime usage, always computed from the event tables (cannot drift from them).
  await sql`
    CREATE VIEW user_usage_summary AS
    SELECT
      u.id AS user_id,
      coalesce(j.succeeded, 0)::bigint AS succeeded,
      coalesce(j.failed, 0)::bigint AS failed,
      coalesce(j.output_bytes, 0)::bigint AS output_bytes,
      coalesce(j.processing_ms, 0)::bigint AS processing_ms,
      coalesce(t.bytes_sent, 0)::bigint AS bytes_sent,
      coalesce(t.transfers, 0)::bigint AS transfers,
      greatest(j.last_requested_at, t.last_transfer_at) AS last_download_activity_at
    FROM users u
    LEFT JOIN (
      SELECT user_id,
        count(*) FILTER (WHERE status = 'succeeded') AS succeeded,
        count(*) FILTER (WHERE status IN ('failed', 'interrupted')) AS failed,
        sum(output_bytes) FILTER (WHERE status = 'succeeded') AS output_bytes,
        sum(processing_ms) AS processing_ms,
        max(requested_at) AS last_requested_at
      FROM download_jobs GROUP BY user_id
    ) j ON j.user_id = u.id
    LEFT JOIN (
      SELECT user_id, sum(bytes_sent) AS bytes_sent, count(*) AS transfers, max(ended_at) AS last_transfer_at
      FROM file_transfers GROUP BY user_id
    ) t ON t.user_id = u.id`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  // Only for local development. Production never migrates down (it would destroy records).
  await sql`DROP VIEW IF EXISTS user_usage_summary`.execute(db);
  for (const t of ['app_settings', 'audit_events', 'file_transfers', 'download_jobs', 'user_limits', 'sessions', 'users', 'roles']) {
    await sql`DROP TABLE IF EXISTS ${sql.table(t)}`.execute(db);
  }
}
