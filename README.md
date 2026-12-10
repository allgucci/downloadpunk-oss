<p align="center">
  <img src="frontend/assets/icon.svg" alt="DownloadPunk logo" width="96" height="96">
</p>

<h1 align="center">DownloadPunk</h1>

<p align="center"><strong>Link in. Video out.</strong><br>
A self-hostable web app that saves public TikTok, Instagram, Facebook and X videos in the best quality the platform offers - straight to your iPhone's Photos, your Android phone or your desktop.</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Node.js 22+" src="https://img.shields.io/badge/node-%3E%3D22-339933.svg">
  <img alt="Self-hosting: Docker Compose" src="https://img.shields.io/badge/self--host-Docker%20Compose-2496ED.svg">
  <a href="https://github.com/allgucci/downloadpunk-oss/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/allgucci/downloadpunk-oss/actions/workflows/ci.yml/badge.svg"></a>
</p>

<p align="center">
  <img src="docs/images/phone-home.png" alt="Paste a link" width="240">
  <img src="docs/images/phone-result.png" alt="Verified result with Save Video" width="240">
</p>

---

## What it is

Saving a video you are allowed to keep should not require sketchy ad-filled websites, browser extensions or sideloaded apps. DownloadPunk is a small, private service you run yourself: paste or share a link, and it prepares a phone-compatible MP4 - copied bit-for-bit from the original whenever possible - and hands it to your phone's native share sheet with one **Save Video** button.

It is built for a household, a team or a small community: an administrator creates accounts, sees usage, and can set per-user limits. There is no public sign-up, no ads, no tracking, and videos never stay on the server.

## Features

- **Four platforms:** TikTok, Instagram (reels, posts), Facebook (videos, reels, share links) and X - including share/short links (`vm.tiktok.com`, `fb.watch`, `t.co`, …).
- **Best available quality, losslessly:** picks the highest resolution, prefers Apple-compatible codecs, avoids TikTok's watermarked stream, merges the original audio, and only converts (high-quality H.264) when no compatible stream exists. Resolution, codecs and size shown are **measured** from the produced file.
- **Made for phones:** installable PWA for iPhone and Android; saves through the native share sheet (iOS: *Save Video* → Photos); Android share target (*Share → DownloadPunk*); each video is transferred once and reused for preview and saving; instant catch-up when you return to the app.
- **Accounts and administration:** administrator-managed accounts (no public registration), administrator portal with users, per-user limits, download activity, usage and bandwidth analytics, estimated egress cost, audit log.
- **Security first:** Argon2id passwords, hashed opaque sessions, strict CSP, rate limits, account isolation, SSRF protections (host allow-lists, public-address checks, DNS pinning for all outbound connections - see [known limitations](docs/authentication.md#known-limitations)), no shell execution, fail-closed configuration. See [docs/authentication.md](docs/authentication.md).
- **Privacy by design:** no video links, titles or IP addresses in the database; videos are temporary files deleted after 30 minutes; optional retention limits for usage records.
- **Easy to self-host:** Docker Compose (PostgreSQL + API + web), or any Node.js + PostgreSQL host.

## Screenshots

| Sign in | Paste a link | Result |
| --- | --- | --- |
| <img src="docs/images/phone-login.png" alt="Sign-in screen" width="220"> | <img src="docs/images/phone-home.png" alt="Home screen" width="220"> | <img src="docs/images/phone-result.png" alt="Result card" width="220"> |

| Administrator overview | Users | User details and limits |
| --- | --- | --- |
| <img src="docs/images/admin-overview.png" alt="Administrator overview" width="300"> | <img src="docs/images/admin-users.png" alt="User list" width="300"> | <img src="docs/images/admin-user.png" alt="User details" width="300"> |

*Screenshots show a demo instance with test accounts and a generated test-pattern video.*

## Supported links

| Platform | Link formats |
| --- | --- |
| TikTok | `tiktok.com/@user/video/…`, `vm.tiktok.com/…`, `vt.tiktok.com/…`, `tiktok.com/t/…` |
| Instagram | `/reel/…`, `/reels/…`, `/p/…`, `/tv/…`, `/share/…` |
| Facebook | `/watch/?v=…`, `/reel/…`, `/<page>/videos/…`, posts, `/share/r/…`, `/share/v/…`, `/share/p/…`, `fb.watch/…` |
| X | `x.com/<user>/status/<id>`, `twitter.com/…`, `/i/status/<id>`, `/status/<id>/video/<n>`, `t.co/…` (videos up to 5 minutes by default) |

**Not supported, by design:** private, login-only, age-gated (without the operator's own session), paywalled or DRM-protected content; live streams; playlists and whole profiles. YouTube is not supported (it blocks downloads from server networks).

## Responsible use

DownloadPunk is for saving **public** videos that you have the right to keep - your own uploads, content whose creator allows it, or uses permitted by law in your country (for example private copies or fair use where applicable). It never bypasses DRM, private accounts, paywalls or platform authentication. You are responsible for complying with the platforms' terms of service and with copyright law. The project is not affiliated with TikTok, Meta, or X Corp.

## Quick start (Docker Compose)

Requirements: Docker with the Compose plugin.

```bash
git clone https://github.com/allgucci/downloadpunk-oss.git downloadpunk && cd downloadpunk
cp .env.example .env     # set PUBLIC_URL, POSTGRES_PASSWORD and SESSION_SECRET
docker compose build
docker compose run --rm --no-deps api node dist/cli/hash-password.js   # choose the admin password
# put ADMIN_BOOTSTRAP_USERNAME and ADMIN_BOOTSTRAP_PASSWORD_HASH='<hash>' into .env
docker compose up -d
```

Open `http://localhost:8080/admin`, sign in, create accounts, then share `http://localhost:8080` with your users (use HTTPS for anything beyond your own computer). The full guide - TLS, backups, upgrades, PaaS deployment, configuration reference and troubleshooting - is in **[docs/self-hosting.md](docs/self-hosting.md)**.

## Technology

| Layer | Stack |
| --- | --- |
| Web app | React 19, TypeScript, Vite, Tailwind CSS, vite-plugin-pwa (Workbox) |
| API | Node.js 22, TypeScript, Express 5, Kysely + `pg`, argon2, zod, Helmet |
| Media | [yt-dlp](https://github.com/yt-dlp/yt-dlp) (pinned), FFmpeg / ffprobe |
| Database | PostgreSQL 14+ |
| Tests | Vitest, Supertest, embedded PostgreSQL, jsdom device profiles |
| Delivery | Docker, Docker Compose, nginx; also runs on PaaS such as Railway + Vercel |

## Architecture

```mermaid
flowchart LR
  P["PWA (phone / desktop)"] -- "bearer token" --> A["API (Node.js)<br/>auth · jobs · admin"]
  A --> Q["Job queue → pipeline<br/>resolve · extract · select · download · finalize · verify"]
  Q -- "yt-dlp (allow-listed hosts)" --> S["TikTok · Instagram · Facebook · X"]
  Q -- "FFmpeg" --> T[("Temporary files (30 min)")]
  A <--> D[("PostgreSQL")]
  A -- "MP4 stream (once)" --> P
```

Guides: [user guide](docs/user-guide.md) · [administration](docs/administration.md) · [self-hosting](docs/self-hosting.md)

Read more: [architecture](docs/architecture.md) · [media pipeline](docs/media-pipeline.md) · [mobile delivery](docs/mobile-delivery.md) · [API](docs/api.md) · [database](docs/database.md) · [security model](docs/authentication.md) · [testing](docs/testing.md) · [reusable components](docs/reusable-components.md).

## Local development

Requirements: Node.js 22+, PostgreSQL 14+, `ffmpeg`/`ffprobe`, `yt-dlp` (`pip install "yt-dlp[default,curl-cffi]"`).

```bash
# API
cd backend
npm ci
cp .env.example .env              # SESSION_SECRET, DATABASE_URL, ALLOWED_ORIGINS=http://localhost:5173
npm run hash-password             # then set ADMIN_BOOTSTRAP_USERNAME / ADMIN_BOOTSTRAP_PASSWORD_HASH in .env
node --env-file=.env --import tsx src/index.ts      # http://localhost:8080

# Web app (second terminal)
cd frontend
npm ci
cp .env.example .env.local        # VITE_API_BASE_URL=http://localhost:8080
npm run dev                       # http://localhost:5173 (portal: /admin)
```

| Command | Where | What |
| --- | --- | --- |
| `npm test` | backend, frontend | Test suites (the backend starts its own PostgreSQL) |
| `npm run typecheck` | backend, frontend | TypeScript |
| `npm run lint` | frontend | oxlint |
| `npm run build` | backend, frontend | Production builds |
| `npm run smoke -- <url> …` | backend | Real extraction against live platforms |
| `npm run hash-password` | backend | Argon2id hash for the first administrator |
| `npm run admin -- list-admins \| reset-password <user>` | backend | Emergency administrator maintenance |
| `npm run icons` | frontend | Regenerate icons and iOS launch images |

## Security and privacy

- Report vulnerabilities privately: see [SECURITY.md](SECURITY.md).
- What is stored: accounts, hashed sessions, technical job metadata (platform, status, timings, resolution, size, codecs) and transferred byte counts. Not stored: videos, links, titles, IP addresses. Details: [docs/authentication.md](docs/authentication.md#privacy) and [docs/database.md](docs/database.md).
- Users are told that administrators can see their usage (counts, platforms, data volumes).

## Contributing

Contributions are welcome - bug reports, fixes, tests, documentation and platform-compatibility work. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Planned work is in [ROADMAP.md](ROADMAP.md); changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE). Third-party components and fonts are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). TikTok, Instagram, Facebook and X are trademarks of their respective owners; DownloadPunk is an independent project.
