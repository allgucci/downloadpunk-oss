# Database

PostgreSQL 14 or newer. Access goes through [Kysely](https://kysely.dev) (type-safe query builder) on [`pg`](https://node-postgres.com); every query is parameterised.

## Migrations

- Migrations live in `backend/src/db/migrations/` and are compiled into the build.
- They run automatically at start-up, under a database lock (concurrent instances wait), each in its own transaction.
- The API refuses to start against a schema that contains migrations it does not know (an older build over a newer database).
- Migrations are additive: an application update never deletes or rewrites existing rows.
- Bookkeeping tables: `schema_migrations`, `schema_migrations_lock`.

## Tables

| Table | Contents |
| --- | --- |
| `roles` | `admin`, `user` |
| `users` | id (immutable UUID), username + normalised (lower-case) username, Argon2id password hash, role, status (`active`/`disabled`/`deleted`), timestamps (created, last login, last activity, password changed, disabled, deleted) |
| `sessions` | SHA-256 hash of the opaque session token (never the token), kind (`app`/`admin`), expiry, last seen, revocation time and reason |
| `user_limits` | Optional per-user quotas: daily/monthly downloads, monthly transferred bytes, concurrent jobs (`NULL` = no limit) |
| `download_jobs` | One row per job: user, platform, status, failure code, request/start/completion times, processing time, output resolution, duration, size, source bytes, codecs, audio present, re-encoded, first delivery time |
| `file_transfers` | One row per HTTP response carrying video: job, user, session, start/end, HTTP status, byte range, file size, bytes actually sent, outcome (`complete`/`interrupted`), full file, repeat, purpose (`download`/`share-preload`/`preview`/`unknown`) |
| `audit_events` | Administrative and security events: when, actor, action, target account, non-sensitive details (JSON) |
| `app_settings` | Key/value settings (egress price, reporting time zone) |
| `user_usage_summary` (view) | Per-user lifetime totals computed from the event tables |

**Never stored:** video files, video URLs, titles, tracking parameters, signed media URLs, IP addresses, plaintext passwords or session tokens.

## Integrity rules (enforced by the database)

- Usernames are unique case-insensitively among non-deleted accounts (partial unique index on the normalised name) and 3-32 characters long.
- A deleted account is a **tombstone**: username, normalised username and password hash must be `NULL` (`users_deleted_has_no_identity`). Its usage stays in the totals as "Deleted user"; a new account with the same name gets a new id.
- Finished jobs must have a completion time (`download_jobs_terminal_completed`).
- Limits, sizes and durations are checked to be positive or non-negative.
- Sessions and limits cascade on user deletion (which only happens through tombstoning, so in practice sessions are revoked explicitly).

## Accounting semantics

- Job rows are keyed by the server-generated job id; the final state is written only by the first terminal transition.
- Transfer rows use a server-generated id per response and `ON CONFLICT DO NOTHING`, so retries never double-count.
- Quotas are checked in a transaction that locks the user's row (`SELECT … FOR UPDATE`), so parallel requests cannot jointly exceed a limit.
- Day and month boundaries follow the reporting time zone (Settings, default UTC).

## Retention

By default records are kept indefinitely (for usage history). Operators can enable automatic cleanup:

- `USAGE_RETENTION_DAYS` (minimum 31): deletes finished job records older than N days and their transfer records. Queued and running jobs are never deleted.
- `AUDIT_RETENTION_DAYS` (minimum 30): deletes audit events older than N days.

Cleanup runs at start-up and then daily; expired and revoked sessions are removed after 7 days.

## Backups

The database holds usernames and password hashes: treat dumps as secrets.

```bash
pg_dump "$DATABASE_URL" --format=custom --file=downloadpunk-$(date +%F).dump          # back up
pg_restore --clean --if-exists --no-owner --dbname="$DATABASE_URL" downloadpunk-YYYY-MM-DD.dump   # restore
```

With Docker Compose: `docker compose exec -T db pg_dump -U downloadpunk -Fc downloadpunk > downloadpunk.dump`.

## Lost administrator password

```bash
DATABASE_URL=postgresql://… npm run admin -- list-admins            # from backend/
DATABASE_URL=postgresql://… npm run admin -- reset-password <username>
docker compose run --rm api node dist/cli/admin.js reset-password <username>   # Docker Compose
```

The new password is read from a hidden prompt; the account is signed out everywhere and the reset is audited.
