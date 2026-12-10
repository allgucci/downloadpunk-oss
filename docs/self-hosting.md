# Self-hosting

DownloadPunk is designed to run on infrastructure you control. Nothing depends on the original authors' servers.

> **Use it responsibly.** Run DownloadPunk only for yourself and people you trust, for content you are entitled to save. You are responsible for complying with the terms of the platforms you access and with copyright law in your jurisdiction.

## Option A: Docker Compose (recommended)

**Prerequisites:** Docker Engine 24+ with the Compose plugin, ~2 GB RAM, ~5 GB disk, outbound HTTPS access. For use outside your LAN, a domain and a TLS-terminating reverse proxy (Caddy, Traefik, nginx, a cloud load balancer).

```bash
git clone https://github.com/allgucci/downloadpunk-oss.git downloadpunk && cd downloadpunk
cp .env.example .env
```

Edit `.env`:

| Variable | Value |
| --- | --- |
| `PUBLIC_URL` | The address users open, e.g. `https://dp.example.com` (or `http://localhost:8080` to try it locally) |
| `POSTGRES_PASSWORD` | A long random string |
| `SESSION_SECRET` | At least 32 random characters: `openssl rand -base64 48` |

Build, create the first administrator, and start:

```bash
docker compose build
docker compose run --rm --no-deps api node dist/cli/hash-password.js   # type the admin password twice
```

Put the printed hash into `.env` **in single quotes** (it contains `$`), together with a username:

```dotenv
ADMIN_BOOTSTRAP_USERNAME=admin
ADMIN_BOOTSTRAP_PASSWORD_HASH='$argon2id$v=19$m=19456,t=2,p=1$…'
```

```bash
docker compose up -d
docker compose logs -f api     # wait for "Created the first administrator account" and "listening"
```

Open `PUBLIC_URL/admin`, sign in, create user accounts, then remove the two `ADMIN_BOOTSTRAP_*` lines from `.env` (they are ignored once an administrator exists).

**What runs:**

| Service | Image | Exposed |
| --- | --- | --- |
| `web` | `frontend/Dockerfile` (nginx, unprivileged): PWA + reverse proxy for `/api` and `/health`, security headers | `WEB_PORT` (8080) |
| `api` | `backend/Dockerfile` (Node 22, yt-dlp, FFmpeg, non-root, tini) | internal only |
| `db` | `postgres:17-alpine`, volume `db-data` | internal only |

**TLS:** point your reverse proxy at `http://<host>:8080` and set `PUBLIC_URL` to the `https://` address (then `docker compose build web && docker compose up -d`). The PWA's install and share features require HTTPS (except on `localhost`). With a TLS reverse proxy in front of the `web` container, set `TRUST_PROXY_HOPS=2` in `.env` (your proxy + nginx) so rate limits apply per real client; make sure your proxy sets `X-Forwarded-For` and that port 8080 is not reachable directly from the internet. Without an extra proxy keep `TRUST_PROXY_HOPS=1`.

**Upgrading:** `git pull && docker compose build && docker compose up -d`. Database migrations run automatically and are additive. Back up first (below).

**Backups:** `docker compose exec -T db pg_dump -U downloadpunk -Fc downloadpunk > downloadpunk-$(date +%F).dump` (contains password hashes - store it privately).

**Updating yt-dlp:** platforms change frequently. Bump `ARG YTDLP_VERSION` in `backend/Dockerfile` (or `docker compose build --build-arg YTDLP_VERSION=<version> api`) when extraction starts failing.

## Option B: from source (Node.js)

**Prerequisites:** Node.js 22+, PostgreSQL 14+, `ffmpeg` + `ffprobe`, and `yt-dlp` with curl-cffi (`python3 -m pip install "yt-dlp[default,curl-cffi]"`).

```bash
# Database (example)
createuser -P downloadpunk && createdb -O downloadpunk downloadpunk

# API
cd backend
npm ci && npm run build
cp .env.example .env            # set SESSION_SECRET, DATABASE_URL, ALLOWED_ORIGINS and NODE_ENV=production
npm run hash-password           # put the hash and a username into ADMIN_BOOTSTRAP_* in .env
node --env-file=.env dist/index.js

# PWA
cd ../frontend
npm ci
VITE_API_BASE_URL=https://api.example.com npm run build   # static files in dist/
```

Serve `frontend/dist` from any static host or web server with an SPA fallback to `index.html` and the security headers from `frontend/nginx.conf` (adjust `connect-src` / `media-src` to include the API origin if it differs from the site's). Run the API under a process manager (systemd, pm2) behind a reverse proxy, as a **single instance** (jobs are held in memory).

## Option C: platform-as-a-service (e.g. Railway + Vercel)

- **API:** deploy `backend/` with its Dockerfile (root directory `/backend`, health check `/health`, **one replica**). Add a managed PostgreSQL and reference its private connection string as `DATABASE_URL` (Railway: `${{Postgres.DATABASE_URL}}`). Set `SESSION_SECRET`, `ALLOWED_ORIGINS=<your PWA origin>` and the bootstrap pair.
- **PWA:** deploy `frontend/` as a Vite static site with `VITE_API_BASE_URL=<your API origin>`. `frontend/vercel.json` provides SPA routing and headers; its CSP allows `*.up.railway.app` for API and media - change `connect-src` and `media-src` if your API lives elsewhere.
- Video traffic goes directly from the API to devices; the static host never proxies video. Egress is billed by the API host.

## Configuration reference (API)

| Variable | Default | Description |
| --- | --- | --- |
| `SESSION_SECRET` | **required** | ≥ 32 characters; signs download links |
| `DATABASE_URL` | **required** | `postgresql://…` |
| `ALLOWED_ORIGINS` | none | Comma-separated browser origins allowed to call the API |
| `ADMIN_BOOTSTRAP_USERNAME`, `ADMIN_BOOTSTRAP_PASSWORD_HASH` | none | One-time first administrator (required until one exists) |
| `PORT` | 8080 | HTTP port |
| `NODE_ENV` | | `production` enables production defaults |
| `TRUST_PROXY_HOPS` | 1 in production, else 0 | Reverse proxies in front of the API; `0` if reachable directly |
| `FILE_TTL_MINUTES` | 30 | Lifetime of prepared files |
| `MAX_FILE_SIZE_MB` | 1024 | Larger videos are refused |
| `MAX_CONCURRENT_JOBS` / `MAX_QUEUED_JOBS` | 2 / 6 | Processing capacity |
| `JOB_TIMEOUT_SECONDS` | 600 | Per-video hard limit |
| `MAX_VIDEO_DURATION_SECONDS` | 300 | Longest X video accepted |
| `SESSION_TTL_DAYS` / `ADMIN_SESSION_TTL_HOURS` | 30 / 12 | Session lifetimes |
| `DOWNLOAD_TOKEN_TTL_MINUTES` | 20 | Download link lifetime |
| `TRANSCODE_PRESET` | `veryfast` | x264 preset (conversion only) |
| `FFMPEG_THREADS` | automatic | Cap FFmpeg threads (1-64) |
| `YTDLP_EGRESS_PINNING` | `on` | Route yt-dlp through the local DNS-pinning proxy. Set `off` only if yt-dlp must use your own outbound proxy (weakens SSRF protection; see docs/authentication.md) |
| `USAGE_RETENTION_DAYS` / `AUDIT_RETENTION_DAYS` | keep | Privacy retention (≥ 31 / ≥ 30 days) |
| `TEMP_DIR`, `YTDLP_PATH`, `FFMPEG_PATH`, `FFPROBE_PATH` | set in the image | Paths |
| `YTDLP_COOKIES_B64`, `INSTAGRAM_COOKIES_B64` | none | Optional cookies of **your own** accounts (secrets); see [media-pipeline.md](media-pipeline.md#optional-platform-sessions) |
| `RAILWAY_USAGE_URL`, `VERCEL_USAGE_URL` | provider dashboards | Cost links in the portal |

Frontend build variable: `VITE_API_BASE_URL` (public, baked into the bundle - never put secrets in `VITE_` variables).

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| API exits with `Invalid configuration` | A required variable is missing or invalid (the message names it) |
| API exits with `No administrator account exists` | Set the two `ADMIN_BOOTSTRAP_*` variables (hash in single quotes in Compose `.env`) |
| `ADMIN_BOOTSTRAP_PASSWORD_HASH … is not an Argon2id hash` | The `$` characters were expanded: quote the value |
| Browser shows "network error" / CORS errors | `PUBLIC_URL` (Compose) or `ALLOWED_ORIGINS` / `VITE_API_BASE_URL` (other setups) do not match the address in the browser exactly (scheme, host, port); rebuild the web image after changing `PUBLIC_URL` |
| `/health` returns 503 with `"database":false` | Database unreachable: check `docker compose ps db` / `DATABASE_URL` |
| Every login says "Too many attempts" | Per-IP limits; behind a proxy, check `TRUST_PROXY_HOPS` |
| `EXTRACTION_FAILED` for many links | Update yt-dlp (see above); some platforms rate-limit data-centre IPs |
| `AGE_RESTRICTED`, `PRIVATE_OR_LOGIN_REQUIRED` | Working as intended: only public content is accessed |
| Install / Save Video missing on phones | Requires HTTPS (or `localhost`); on iOS use Safari's Add to Home Screen |
| Lost admin password | `docker compose run --rm api node dist/cli/admin.js reset-password <username>` |
