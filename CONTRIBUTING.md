# Contributing to DownloadPunk

Thanks for your interest! Bug reports, fixes, documentation, tests and platform-compatibility work are all welcome.

## Ground rules

- DownloadPunk works only with **public content users are entitled to save**. Contributions that bypass DRM, paywalls, private-content access controls, platform authentication or rate limits will not be accepted.
- Never commit secrets, cookies, `.env` files, personal data, real user data or private video links - including in tests, fixtures, screenshots and issue text. Use the placeholders in `.env.example`.
- Do not weaken existing protections (URL allow-list, SSRF checks, authentication, account isolation, rate limits) without discussing it in an issue first.
- Be kind: see the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately: see [SECURITY.md](SECURITY.md).

## Getting started

Requirements: Node.js 22+, Git. For running the full app locally you also need PostgreSQL 14+, `ffmpeg`/`ffprobe` and `yt-dlp` (or use Docker Compose - see [docs/self-hosting.md](docs/self-hosting.md)).

```bash
git clone https://github.com/<your-username>/downloadpunk-oss.git downloadpunk && cd downloadpunk   # your fork
cd backend && npm ci && npm test        # starts its own PostgreSQL for the tests
cd ../frontend && npm ci && npm test
```

Run the app from source:

```bash
# terminal 1 - API (needs a PostgreSQL database)
cd backend
cp .env.example .env                    # set SESSION_SECRET, DATABASE_URL, ALLOWED_ORIGINS=http://localhost:5173
npm run hash-password                   # put the hash + a username into ADMIN_BOOTSTRAP_* in .env
node --env-file=.env --import tsx src/index.ts     # or: npm run build && node --env-file=.env dist/index.js

# terminal 2 - PWA
cd frontend
cp .env.example .env.local              # VITE_API_BASE_URL=http://localhost:8080
npm run dev                             # http://localhost:5173 (portal at /admin)
```

Useful docs: [architecture](docs/architecture.md), [API](docs/api.md), [media pipeline](docs/media-pipeline.md), [testing](docs/testing.md).

## Making a change

1. Open an issue first for anything non-trivial, so we can agree on the approach.
2. Create a branch from `main`. Keep pull requests focused; one topic per PR.
3. Add or update tests. Every bug fix should come with a test that fails without it.
4. Run the checks for each package you touched:
   ```bash
   npm run typecheck && npm test            # backend and frontend
   npm run lint && npm run build            # frontend
   ```
5. For extraction changes, try real links with `npm run smoke -- <public url>` in `backend/` and describe the results (no private links).
6. For UI changes, check a phone-sized viewport; for save/share changes, test on a real iPhone and Android phone if you can and say what you tested.
7. Update documentation and `CHANGELOG.md` (under "Unreleased") for user-visible changes.

## Style

- TypeScript strict mode, ES modules, small focused modules.
- Prefer clear names and short comments that explain *why*.
- User-facing messages are plain, specific and never blame the user.
- Commit messages: [Conventional Commits](https://www.conventionalcommits.org) style (`feat:`, `fix:`, `perf:`, `docs:`, `test:`, `chore:`).

## Licensing

By contributing you agree that your contributions are licensed under the project's [MIT License](LICENSE).
