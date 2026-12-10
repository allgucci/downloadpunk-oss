# Testing

| Command (in `backend/` or `frontend/`) | What it runs |
| --- | --- |
| `npm test` | Vitest suites |
| `npm run typecheck` | TypeScript (strict) |
| `npm run lint` | oxlint (frontend) |
| `npm run build` | Production build |
| `npm run smoke -- <url> …` (backend) | **Real** extraction and processing against live platforms (needs yt-dlp, FFmpeg and network access; files are deleted afterwards) |

## Backend

- **Real PostgreSQL, no mocks.** `tests/globalSetup.ts` starts one PostgreSQL server with [`embedded-postgres`](https://github.com/leinelissen/embedded-postgres) (official binaries, downloaded once by npm), migrates a template database, and every test app clones it (`CREATE DATABASE … TEMPLATE`), so tests are isolated and parallel-safe.
- **HTTP-level tests** with Supertest against the real Express app: authentication, sessions, account isolation, admin authorisation, quotas, accounting idempotency, Range requests, download tokens, rate limits, CORS.
- **Pipeline tests** with fake yt-dlp/FFmpeg adapters covering format selection, fallbacks, audio status, diagnostics and error classification, plus a real-FFmpeg merge test (skipped when FFmpeg is not installed).
- **Security tests:** URL allow-list and canonicalisation, redirect validation, private/reserved IPv4 and IPv6 classification, path containment, password policy, token forgery/expiry, enumeration resistance.
- Argon2 parameters are lowered in tests for speed (`setHashParams`); production parameters are covered separately.

Requirements: Node 22+. FFmpeg on `PATH` enables the real-FFmpeg test. The first run downloads the PostgreSQL binaries for your platform.

## Frontend

- Vitest + jsdom with a minimal React renderer (`src/test/dom.ts`).
- **Device profiles** (`src/test/devices.ts`): iPhone Safari, installed iOS PWA, Galaxy/Pixel Chrome, Samsung Internet, low-memory Android, desktop. Tests stub `navigator.share/canShare`, the clipboard and memory hints to verify each save path.
- Covers the job runner (polling, de-duplication, foreground recovery, timeouts), the single-transfer preview, the login screen, settings, history storage, the administrator portal and formatting helpers.

## Continuous integration

`.github/workflows/ci.yml` runs backend and frontend checks on every push and pull request, then builds the Docker images and runs a Docker Compose smoke test (health check through the proxy, CSP header, authentication errors, first-administrator bootstrap). `security.yml` runs gitleaks over the commit history and over the checked-out files, `npm audit` and dependency review; `codeql.yml` runs CodeQL. CodeQL and dependency review are free only for public repositories, so on a private fork or mirror they are skipped automatically instead of failing. No workflow has access to secrets or deployment credentials.

## Manual checks before a release

- Real extraction on all four platforms (`npm run smoke`).
- Save Video on a physical iPhone (Photos) and an Android phone.
- Install the PWA on both, share a link from a platform app (Android), and return to the app while a video is being prepared.
