# Third-party notices

DownloadPunk's own source code is released under the [MIT License](LICENSE). It uses the third-party software and assets below, each under its own license. License texts of npm packages are included in each package (`node_modules/<package>/LICENSE`).

## Distributed in the web app bundle

| Component | License | Notes |
| --- | --- | --- |
| [React](https://react.dev), React DOM, scheduler | MIT | UI library |
| [Orbitron](https://github.com/theleagueof/orbitron) via `@fontsource/orbitron` | SIL Open Font License 1.1 | Display font (bundled `.woff2` files) |
| [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) via `@fontsource-variable/jetbrains-mono` | SIL Open Font License 1.1 | Monospace font (bundled `.woff2` files) |
| Workbox runtime (generated service worker) | MIT | Offline app shell |

The OFL permits bundling and redistribution of the fonts with software; the font files are not sold separately and keep their reserved names.

## API runtime (npm packages)

The API's 101 production npm packages (including Express, Kysely, `pg`, argon2, zod, helmet, cors, express-rate-limit, undici and ipaddr.js) are licensed under MIT (91), ISC (8) and BSD-3-Clause (1: `qs`, used by Express), plus [guarded-fetch](https://github.com/vercel-labs/guarded-fetch) under Apache-2.0 (DNS-pinned outbound requests). All are compatible with the MIT license. Run `npm ls --omit=dev --all` in `backend/` for the exact list.

## Programs used by the API (not linked; run as separate processes)

| Program | License | Notes |
| --- | --- | --- |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | The Unlicense | Installed from PyPI in the Docker image; optional `curl-cffi` (MIT) |
| [FFmpeg](https://ffmpeg.org) / ffprobe | LGPL-2.1+ / GPL-2.0+ (Debian builds include GPL components such as libx264) | Installed from Debian packages in the Docker image |
| [Node.js](https://nodejs.org) | MIT | Base image `node:22-bookworm-slim` |
| [PostgreSQL](https://www.postgresql.org) | PostgreSQL License | Database (Docker Compose uses `postgres:17-alpine`) |
| [nginx](https://nginx.org) | BSD-2-Clause | Web container (`nginxinc/nginx-unprivileged`) |
| [tini](https://github.com/krallin/tini) | MIT | Init process in the API image |

DownloadPunk invokes yt-dlp and FFmpeg as external programs and does not include or link their code, so the MIT license of this repository is unaffected. **If you publish prebuilt Docker images**, they contain these programs: comply with their licenses (for FFmpeg's GPL components, Debian's corresponding source is available from the Debian archive).

## Development-only tools (not distributed)

Build and test tools such as Vite, TypeScript, Vitest, oxlint, Tailwind CSS, `sharp` (Apache-2.0; bundles libvips under LGPL-3.0, used only by `npm run icons`), `lightningcss` (MPL-2.0), `caniuse-lite` (CC-BY-4.0 data) and `embedded-postgres` (MIT; downloads PostgreSQL binaries for tests) are used only during development and are not part of the distributed application.

## Trademarks

TikTok, Instagram, Facebook and X are trademarks of their respective owners. DownloadPunk is an independent project, not affiliated with, endorsed by or sponsored by ByteDance, Meta Platforms or X Corp. The simplified platform icons in the interface are used only to indicate which link a user pasted. The MIT license does not grant any trademark rights.

## DownloadPunk assets

The DownloadPunk name, logo (`frontend/assets/icon.svg`), icons, launch images and animated intro were created for this project and are covered by the repository license.
