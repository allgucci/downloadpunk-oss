# Roadmap

This is a plan, not a promise: priorities may change with contributor interest and platform changes. Items marked ✅ already exist; everything else is planned. Suggestions are welcome as [feature requests](.github/ISSUE_TEMPLATE/feature_request.yml).

## Already available (v1.0.0)

- ✅ TikTok, Instagram, Facebook and X public videos, including share/short links
- ✅ Best available quality with lossless stream copy; conversion only when unavoidable
- ✅ iPhone and Android PWA with native share-sheet saving, Android share target, single-transfer delivery
- ✅ Administrator-managed accounts, administrator portal, per-user quotas, usage and bandwidth analytics, audit log
- ✅ Argon2id passwords, hashed opaque sessions, SSRF protection, rate limits, strict CSP
- ✅ Docker Compose self-hosting, CI with security scanning
- ✅ Per-stage processing diagnostics

## Months 1-2: foundations for contributors

- **Testing:** browser end-to-end tests (Playwright) for login, job flow, save/share paths and the portal; scheduled "canary" extraction checks against a small set of public test videos; coverage reporting.
- **Provider-neutral administration:** the portal's cost section currently names Railway and Vercel; make labels and links follow the configured hosting providers.
- **Developer tooling:** one-command development environment (Compose override with hot reload); seeded demo data; `make`/npm scripts for common tasks.
- **Documentation:** architecture decision records; a platform-support matrix with known limitations; translated quick-start.
- **Security:** pin GitHub Actions to commit SHAs; signed release artifacts; DNS pinning for share-link resolution (closes the theoretical DNS-rebinding window), preferably by adopting a maintained undici-based SSRF library.

## Months 3-4: reliability and performance

- **Media processing:** automatic retry with backoff for transient platform errors; clearer per-platform error guidance; configurable yt-dlp update channel with a compatibility check.
- **Performance:** optional server-generated poster frame so phone previews appear instantly while the file loads; hardware-accelerated encoding where available (opt-in, quality-verified); CPU-aware FFmpeg thread defaults based on production diagnostics.
- **Persistence:** optional durable job queue so in-flight jobs survive restarts.
- **Mobile experience:** better large-file handling on low-memory phones; progress for the in-memory load; resumable downloads.

## Months 5-6: modularity, accessibility and community

- **Modular architecture / reusable libraries:** publish the PWA Web Share video saver as a standalone package (framework-agnostic core + React hook), then evaluate the Apple-compatible yt-dlp format planner (see [docs/reusable-components.md](docs/reusable-components.md)).
- **Platform compatibility:** evaluate additional platforms with public, extractor-supported video, each with allow-lists and tests; never platforms that require circumventing access controls.
- **Accessibility:** WCAG 2.2 AA audit (keyboard navigation, screen-reader labels, contrast, reduced motion) and fixes for the app and portal.
- **Privacy:** per-user data export and self-service account deletion request; privacy dashboard for operators.
- **Community:** good-first-issue labels, contributor recognition, regular releases with changelogs.

## Out of scope

Bypassing DRM, paywalls, private accounts or platform authentication; bulk/automated scraping of profiles or playlists; storing videos permanently on the server.
