# HTTP API

Base URL: your API origin (for Docker Compose, the same origin as the website). All request and response bodies are JSON unless noted. Authentication uses `Authorization: Bearer <token>`; the API never uses cookies.

Errors always look like:

```json
{ "error": { "code": "UNAUTHORIZED", "message": "Please sign in." } }
```

Common codes: `INVALID_INPUT`, `INVALID_URL`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `RATE_LIMITED`, `LIMIT_REACHED`, `BUSY`, `EXPIRED`, plus extraction/processing codes such as `EXTRACTION_FAILED`, `AGE_RESTRICTED`, `VIDEO_TOO_LONG`, `TOO_LARGE`.

Rate limits (per client IP unless noted): login 10 failures / 15 min (also per username, and 200 / hour globally), job creation 40 / 10 min, all `/api` requests 240 / min. Request bodies are limited to 8 KB.

## Health

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/health` | none | `{"status":"ok"|"degraded","auth":"accounts","ytdlp":"<version>","ffmpeg":true,"database":true,"uptimeSec":n}`; HTTP 503 when yt-dlp, FFmpeg or the database is unavailable |

## Downloader API

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| POST | `/api/auth/login` | none | Body `{"username","password"}` → `{"token","expiresAt","user":{"id","username","role"}}`. Same error for unknown user and wrong password |
| GET | `/api/auth/session` | app token | Current session and user |
| POST | `/api/auth/logout` | app token | Revokes this session (204) |
| GET | `/api/me` | app token | The user's own usage this day/month and limits |
| POST | `/api/jobs` | app token | Body `{"url"}` → `201 {"job"}`; `200 {"job","deduped":true}` when the same video is already being prepared for this user |
| GET | `/api/jobs/:id` | app token (owner) | Job status; when `status` is `ready`, includes verified `result` metadata and `downloadUrl` / `previewUrl` |
| DELETE | `/api/jobs/:id` | app token (owner) | Cancels the job and deletes its files (204) |
| GET | `/api/jobs/:id/file?dt=…` | download token or owner's bearer token | Streams the MP4. Supports `Range`. `disposition=inline` for previews; `purpose=download|share-preload` is informational |

Job statuses: `queued → resolving → extracting → downloading → processing → ready`, or `failed` / `expired`. Another user's job always returns the same `404` as a job that does not exist.

Example:

```bash
TOKEN=$(curl -s -X POST "$API/api/auth/login" -H 'content-type: application/json' \
  -d '{"username":"alice","password":"…"}' | jq -r .token)
JOB=$(curl -s -X POST "$API/api/jobs" -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"url":"https://www.tiktok.com/@user/video/1234567890123456789"}' | jq -r .job.id)
curl -s "$API/api/jobs/$JOB" -H "authorization: Bearer $TOKEN" | jq .job.status
```

Browsers must send an `Origin` listed in `ALLOWED_ORIGINS`; requests without an `Origin` header (curl, scripts) are allowed by CORS but still need a valid token.

## Administrator API (`/api/admin`)

Every route except login requires an **administrator** session token (`dpx_…`, separate from downloader tokens). The administrator role is re-checked against the database on every request.

| Method | Path | Description |
| --- | --- | --- |
| POST | `/auth/login` | Administrator sign-in (same body as the downloader login) |
| GET | `/auth/session` | Current administrator session |
| POST | `/auth/logout` | Ends the session |
| POST | `/account/password` | Change own password `{"currentPassword","newPassword"}` |
| GET | `/overview?range=today|7d|30d|month|all&from&to` | Totals, per-platform and time-series usage, estimated egress cost |
| GET | `/users?status=&q=&page=&pageSize=` | List / search accounts |
| POST | `/users` | Create a standard user `{"username","password"}` |
| GET | `/users/:id` | Account details and statistics |
| PATCH | `/users/:id` | `{"username"?, "role"?: "admin"|"user"}` |
| POST | `/users/:id/password` | Reset password `{"password"}` (revokes the account's sessions) |
| POST | `/users/:id/disable`, `/users/:id/enable` | Disable (cancels jobs, revokes sessions) / re-enable |
| POST | `/users/:id/revoke-sessions` | Sign the account out everywhere |
| PUT | `/users/:id/limits` | `{"dailyDownloads","monthlyDownloads","monthlyTransferBytes","maxConcurrentJobs"}` (each a positive integer or `null`) |
| DELETE | `/users/:id` | Delete (anonymous tombstone keeps usage totals) |
| GET | `/users/:id/analytics?range=&platform=` | Per-user analytics |
| GET | `/activity?range=&userId=&platform=&status=&page=&pageSize=` | Job activity |
| GET | `/audit?userId=&page=&pageSize=` | Audit log |
| GET / PUT | `/settings` | `{"egressPriceUsdPerGb","reportingTimezone"}` |

Request bodies are validated with strict schemas: unknown fields are rejected. Responses are sent with `Cache-Control: no-store, private`. The last active administrator cannot be disabled, demoted or deleted.
