# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.0.0] - 2026-12-11

First open-source release. It packages the features developed privately since November 2026 (summarised below) together with release preparation work.

### Added

- Open-source release files: MIT license, third-party notices, README, contributor guide, code of conduct, security policy, roadmap and developer documentation (`docs/`).
- Self-hosting: Docker Compose stack (PostgreSQL, API, nginx web container with security headers and API proxy), root `.env.example`, troubleshooting guide.
- `hash-password` and `admin` maintenance commands are now compiled into the API image (`node dist/cli/…`).
- Optional privacy retention: `USAGE_RETENTION_DAYS` and `AUDIT_RETENTION_DAYS`.
- Start-up log line showing the trusted proxy configuration.
- GitHub Actions: CI (backend, frontend, Docker Compose smoke test), CodeQL, secret scanning, npm audit, dependency review; Dependabot; issue and pull request templates.

### Security

- DNS pinning for every outbound connection the server starts: share-link resolution uses guarded-fetch's validating connector; ffprobe media probes and yt-dlp (including FFmpeg downloads it starts) go through local CONNECT proxies that connect only to validated public addresses on port 443. Proxy-bypass variables are removed from child processes. Regression tests with a rebinding DNS server. Known limitations are documented in `docs/authentication.md` (public destinations remain reachable).
- Administrator statistics read their `range`, `from` and `to` parameters as plain strings (CodeQL `js/type-confusion-through-parameter-tampering`; admin-only, not reachable as an array with the default query parser).
- SSRF protection classifies more IPv6 forms as non-public: IPv4-compatible and IPv4-translated addresses, 6to4, Teredo, local-use NAT64, discard-only, ORCHID and site-local ranges.
- Dependency updates resolving npm audit advisories (`cross-spawn`; `glob`/`minimatch` in the PWA build tooling via an override).

### Changed

- Example configuration uses neutral placeholders; production hostnames removed from examples and tests.

## Pre-release history (private development)

These versions were not published; the history is summarised for context.

### 2026-12-01 - Performance

- Phones download each finished video once: the preview plays the copy loaded for Save Video (object URL), halving transferred data.
- Immediate job refresh when the app returns to the foreground; status requests time out and recover.
- Per-stage processing diagnostics in server logs; optional `FFMPEG_THREADS`.

### 2026-11-28 - Accounts and administration

- Administrator-managed multi-user accounts (no public registration), Argon2id passwords, opaque hashed sessions, PostgreSQL persistence.
- Administrator portal: users, limits, download activity, usage and bandwidth analytics, estimated egress cost, audit log, settings.
- Server-side, idempotent usage and per-user bandwidth accounting; optional per-user quotas.
- X (Twitter) video support with a 5-minute limit. YouTube support was added and then removed (YouTube blocks server-side downloads from data-centre networks).
- Animated start-up intro.

### 2026-11-26 - 2026-11-27 - Initial implementation

- PWA for iPhone, Android and desktop; TikTok, Instagram and Facebook links including share links.
- yt-dlp extraction restricted to allow-listed extractors; SSRF protections for share-link resolution (host allow-lists, public-address checks).
- Best-quality format selection with stream copy whenever possible; iPhone-compatible MP4 output; measured result metadata.
- Native share sheet saving on iPhone and Android, Android share target and install support.
- Instagram audio handling and optional owner-session fallback for age-restricted public posts.
