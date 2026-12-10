# Administration

The administrator portal lives at `/admin` on your DownloadPunk address. It has its own sign-in, its own session (12 hours, ends when the tab closes) and a separately loaded code bundle.

## First administrator

Created once from `ADMIN_BOOTSTRAP_USERNAME` and `ADMIN_BOOTSTRAP_PASSWORD_HASH` (see [self-hosting.md](self-hosting.md)). The bootstrap only runs when no administrator exists; it never resets or takes over an account. Remove both variables after your first sign-in.

## Managing users

- **Create** standard users with an initial password (12-256 characters, must not contain the username). There is no public registration.
- **Search and filter** by status; open a profile to see statistics.
- **Change username, reset password, disable/re-enable, sign out everywhere, promote/demote, delete.** Destructive actions ask for confirmation; deleting requires typing the username.
- Password resets, disabling, deleting and role changes revoke the account's sessions. Disabling and deleting also cancel its jobs, delete their files and invalidate its download links immediately.
- The last active administrator can never be disabled, demoted or deleted; administrators cannot remove their own access.
- **Deleting** removes the username, password hash, sessions and limits. An anonymous tombstone keeps the account id so totals stay correct ("Deleted user"); a new account with the same name gets a new id.

## Limits (optional, off by default)

Per user: successful downloads per day and per month, video data per month, videos at the same time. Limits are enforced in a database transaction that locks the user's row, so parallel requests cannot exceed them; queued and running jobs count until they fail, and failed jobs never use quota. Day and month boundaries follow the reporting time zone (Settings, default UTC). Application-wide limits always apply as well.

## Usage accounting

- **Job:** request/start/completion times, status, failure code, processing time, output resolution/duration/size/codecs, audio present, re-encoded, and **source bytes** (media received from the platform).
- **Transfer:** one record per HTTP response that carried video. The server counts the bytes it actually sent (Range requests count only the requested part; interrupted transfers count what was sent). The first complete full-file transfer marks the video **delivered**; later ones are **repeats**.
- **Prepared vs delivered vs saved:** *prepared* when the MP4 is ready, *delivered* when a complete copy reached the device. Saving into Photos happens on the phone and cannot be verified.

## Costs

All figures use decimal units (1 GB = 1,000,000,000 bytes).

- **Estimated egress cost** = video data delivered × the configured price per GB (Settings; default $0.05/GB, a typical cloud egress rate - set your provider's).
- It covers the directly attributable video payload only: not TLS/HTTP overhead, API JSON, platform metadata requests, CPU, memory or storage. Your hosting provider's bill is authoritative.
- The portal links to provider usage dashboards (`RAILWAY_USAGE_URL`, `VERCEL_USAGE_URL`). Known limitation: the cost section's wording assumes the reference Railway + Vercel deployment; on other hosts, set the price to your provider's and treat those labels as "API host" and "static host" (a provider-neutral version is on the roadmap).

## Audit log

Account creation, username and role changes, password resets, disabling, re-enabling, deletion, session revocation, limit and settings changes, and administrator sign-ins (including failures) and sign-outs. It stores who acted, what was done, the affected account and when - never passwords, hashes, tokens or cookies.

## Privacy duties

Users see a notice that administrators can see their usage (downloads, platforms, data volumes). Consider enabling `USAGE_RETENTION_DAYS` / `AUDIT_RETENTION_DAYS`, and tell your users how long records are kept.
