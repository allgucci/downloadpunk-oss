# Architecture

DownloadPunk is two deployable parts plus a database:

| Part | Stack | Responsibility |
| --- | --- | --- |
| `frontend/` | React 19, TypeScript, Vite, Tailwind CSS, vite-plugin-pwa (Workbox) | Installable PWA: paste/share a link, follow the job, preview and save the video; separate administrator portal at `/admin` |
| `backend/` | Node.js 22, TypeScript, Express 5, Kysely + `pg`, argon2, yt-dlp, FFmpeg | Accounts and sessions, link validation, extraction, media processing, temporary file delivery, usage accounting, administrator API |
| PostgreSQL 14+ | | Accounts, sessions, limits, job and transfer records, audit log, settings. **Never** videos, video links or titles |

```mermaid
flowchart LR
  subgraph Device["Phone / desktop browser"]
    PWA["PWA (React)<br/>service worker"]
    Admin["/admin portal<br/>(lazy-loaded bundle)"]
  end
  subgraph Server["API container (Node.js)"]
    API["Express API<br/>auth · jobs · files · admin"]
    JM["Job manager<br/>(in-memory queue)"]
    PL["Pipeline<br/>resolve → extract → select → download → finalize → verify"]
    TMP[("Temporary files<br/>30 min TTL")]
  end
  DB[("PostgreSQL")]
  Platforms["TikTok · Instagram · Facebook · X<br/>(public content only)"]

  PWA -- "Bearer token, JSON" --> API
  Admin -- "Admin bearer token" --> API
  API --> JM --> PL
  PL -- "yt-dlp / HTTPS (allow-listed hosts)" --> Platforms
  PL -- "FFmpeg / ffprobe" --> TMP
  API -- "Range-capable MP4 stream" --> PWA
  API <--> DB
```

## Request flow

1. The user pastes or shares a link. The PWA detects the platform locally (for instant feedback) and calls `POST /api/jobs` with its session token.
2. The API validates the link against an exact host allow-list, reserves the job under the user's limits (one short database transaction) and queues it in memory.
3. The job manager runs at most `MAX_CONCURRENT_JOBS` pipelines at once. The pipeline resolves share links, extracts metadata with yt-dlp, selects the best stream(s), downloads them, builds an iPhone-compatible MP4 with FFmpeg (stream copy whenever possible) and measures the result with ffprobe. See [media-pipeline.md](media-pipeline.md).
4. The PWA polls `GET /api/jobs/:id` (every 0.9 s while running). Progress lives only in memory; the database only records the job's start and final state, in the background.
5. When the job is ready, the response carries short-lived download URLs (HMAC token bound to the job and session). The phone downloads the MP4 **once** and uses that copy for both the preview and the native share sheet. See [mobile-delivery.md](mobile-delivery.md).
6. Every response that carries video is metered server-side and recorded as a transfer (per-user bandwidth accounting).
7. Prepared files are deleted after `FILE_TTL_MINUTES` (default 30), on failure, cancellation, shutdown and start-up.

## Backend modules (`backend/src`)

| Module | Purpose |
| --- | --- |
| `index.ts` | Start-up: configuration, database migration, first-administrator bootstrap, services, HTTP server, graceful shutdown |
| `config.ts` | Environment parsing and validation (refuses to start insecurely) |
| `app.ts` | Express app: security middleware, rate limits, downloader API (auth, jobs, files) |
| `routes/admin.ts` | Administrator API (`/api/admin/*`) |
| `auth/` | Argon2id password hashing and policy, session service, download-token HMAC |
| `platforms/detect.ts` | URL parsing: platform detection, canonicalisation, tracking-parameter removal, allow-list |
| `net/` | Share-link resolution (manual redirects) and SSRF protection |
| `extract/` | yt-dlp wrapper, remote stream probing, format selection |
| `media/ffmpeg.ts` | FFmpeg/ffprobe wrapper (finalize, probe) |
| `jobs/` | Job manager (queue, concurrency, timeouts, expiry) and the processing pipeline |
| `storage/tempStore.ts` | Per-job temporary directories, path containment, cleanup |
| `usage/` | Usage accounting, quotas, analytics queries, time ranges |
| `users/`, `audit.ts`, `settings.ts`, `bootstrap.ts` | User management, audit log, application settings, first administrator |
| `db/` | Kysely database, types and migrations |
| `cli/` | `hash-password` and `admin` maintenance commands (shipped in the Docker image) |
| `util/` | Shell-free process runner, CPU sampling for diagnostics |

The API is a single process with an in-memory job queue, so it must run as **one replica**. Accounts, sessions and usage are in PostgreSQL; jobs and their files are deliberately ephemeral.

## Frontend modules (`frontend/src`)

| Module | Purpose |
| --- | --- |
| `main.tsx`, `App.tsx` | Entry point and routing (`/admin` loads the portal bundle lazily); session handling |
| `components/` | Login screen, paste card, job panel (progress, result card, save/share), settings sheet, history list, icons |
| `hooks/useJobRunner.ts` | Job submission, polling, foreground recovery, de-duplication of repeated submissions |
| `hooks/useShareFile.ts` | Loads the finished MP4 once into memory for the Web Share API and the preview player (object URL) |
| `lib/api.ts` | Typed API client (bearer token, no cookies) |
| `lib/device.ts`, `lib/save.ts` | Capability detection (iOS/Android, file sharing, memory hints) and save/share behaviour |
| `lib/storage.ts` | Local session, per-account history and preferences (localStorage) |
| `lib/platform.ts` | Client-side link detection (mirrors the server's allow-list) |
| `admin/` | Administrator portal: overview, users, activity, usage analytics, audit log, settings, account |
| `public/intro-gate.js` | Animated start-up intro gate (runs before first paint) |

The PWA is static: it can be hosted on any static host or the bundled nginx container. The service worker precaches the app shell; API calls are never cached (`navigateFallbackDenylist: /api/`).

## Deployment architecture

Two supported layouts (details in [self-hosting.md](self-hosting.md)):

- **Docker Compose (single host):** `web` (nginx: PWA + reverse proxy for `/api`), `api` and `db`. The browser sees one origin; the API and database are not published.
- **Platform-as-a-service:** the API container on a container host (e.g. Railway) with a managed PostgreSQL on a private network, and the PWA on a static host (e.g. Vercel). The API's `ALLOWED_ORIGINS` and the PWA's `VITE_API_BASE_URL` / Content-Security-Policy must name each other.

In both layouts video traffic flows directly from the API to the device; the static host never proxies video.

## Design principles

- **Public content only.** No DRM circumvention, no private-content access, no credential collection. Optional platform sessions are the operator's own and are used only as documented fallbacks.
- **Quality first, conversion last.** Streams are copied bit-for-bit when the device can play them; conversion happens only when no compatible stream exists at the best resolution.
- **Verified facts in the UI.** Resolution, codecs and sizes shown to users are measured from the produced file.
- **Fail closed.** Missing secrets, an unreachable database or a missing administrator stop the server from starting.
- **Minimal data.** No video links, titles or IP addresses in the database; videos are temporary files.
