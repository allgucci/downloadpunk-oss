# Authentication, authorisation and security model

## Accounts

- No public registration: administrators create accounts in the portal (`/admin`). The first administrator is created once from `ADMIN_BOOTSTRAP_USERNAME` + `ADMIN_BOOTSTRAP_PASSWORD_HASH` (an Argon2id hash; the plaintext password is never configured). The bootstrap is ignored once any administrator exists and never resets an existing account.
- Roles: **administrator** (downloader + portal) and **standard user** (downloader only).
- Usernames: 3-32 characters (letters, digits, `.`, `_`, `-`), unique case-insensitively.
- Passwords: 12-256 characters, must not contain the username, no composition rules (NIST SP 800-63B style). Stored only as Argon2id (19 MiB, t=2, p=1, OWASP baseline); hashes are upgraded at the next login when parameters change.

## Sign-in workflow

```mermaid
sequenceDiagram
  participant B as Browser (PWA)
  participant A as API
  participant D as PostgreSQL
  B->>A: POST /api/auth/login {username, password}
  A->>A: rate limits (IP, username, global)
  A->>D: find user by normalised username
  A->>A: Argon2id verify (dummy verify if user unknown: same time, same answer)
  A->>D: insert session (SHA-256 of new random token, kind=app, expiry)
  A-->>B: {token: "dpa_…", expiresAt, user}
  B->>A: GET /api/jobs/:id  (Authorization: Bearer dpa_…)
  A->>D: session by token hash, not revoked/expired, user active
  A-->>B: job (owner only)
```

- Tokens are 256-bit random values with a kind prefix (`dpa_` downloader, `dpx_` administrator); only their SHA-256 is stored, so a database leak reveals no usable token. Each kind works only on its own API.
- Lifetimes: 30 days (downloader), 12 hours (portal, kept in `sessionStorage` so it also ends with the tab).
- Every request checks the session in the database, so logout, password resets, disabling and deletion take effect immediately.
- Unknown usernames and wrong passwords return the same error with the same timing. A disabled account is only reported as disabled after a correct password.

## Download links

Video files are fetched by media elements and `fetch()` without custom headers, so file URLs carry a short-lived token: `dt=<expiry>.<sessionId>.<HMAC-SHA256>` bound to one job and the session that requested it (`SESSION_SECRET` signs it). The server also checks that the session is still live and owns the job. Rotating `SESSION_SECRET` invalidates open links.

## Authorisation

- Jobs, files and statistics are bound to the owner's immutable account id; another user's job returns the same 404 as a missing job.
- Administrator routes re-check the **current** role in the database on every request.
- Strict request schemas reject unknown fields (no mass assignment); all SQL is parameterised.
- The last active administrator cannot be disabled, demoted or deleted; administrators cannot remove their own access.
- Disabling or deleting an account revokes its sessions, cancels its jobs and deletes their files.

## Transport and browser security

- **No cookies:** bearer tokens only, so classic CSRF does not apply. CORS allows only `ALLOWED_ORIGINS`.
- **API headers:** Helmet (CSP `default-src 'none'`, `frame-ancestors 'none'`, `nosniff`, …), `X-Powered-By` disabled, 8 KB JSON bodies.
- **PWA headers** (`frontend/vercel.json`, `frontend/nginx.conf`): strict CSP (`script-src 'self'`, no inline scripts, no third-party origins), `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy: no-referrer`, restrictive `Permissions-Policy`.
- **XSS:** React escapes all rendered values; no `dangerouslySetInnerHTML`, `eval` or HTML injection sinks.

## Rate limiting and abuse prevention

| Limit | Value |
| --- | --- |
| Failed logins per IP | 10 / 15 min |
| Failed logins per username (existing or not) | 10 / 15 min |
| Failed logins overall | 200 / hour |
| Job creation | 40 / 10 min per IP |
| All API requests | 240 / min per IP |
| Concurrent jobs / queue | `MAX_CONCURRENT_JOBS` (2) / `MAX_QUEUED_JOBS` (6) |
| File size / job time | `MAX_FILE_SIZE_MB` (1024) / `JOB_TIMEOUT_SECONDS` (600) |
| Per-user quotas | optional: daily/monthly downloads, monthly data, concurrent jobs |

Client IPs come from `X-Forwarded-For` only for `TRUST_PROXY_HOPS` proxies (default 1 in production). **Set `TRUST_PROXY_HOPS=0` if the API is reachable directly**, otherwise clients could spoof their address to evade per-IP limits.

## Server-side request forgery

The server only ever contacts video platforms, and only for links that passed validation:

- exact host allow-list per platform (no wildcards beyond documented subdomains), HTTPS only;
- every redirect hop is re-validated against the allow-list; raw IP hosts are rejected;
- every hostname must resolve exclusively to public unicast addresses: private, loopback, link-local/cloud-metadata, CGNAT, multicast, documentation and reserved IPv4 ranges, and IPv6 equivalents including IPv4-mapped/-compatible/-translated forms, NAT64, 6to4, Teredo, ULA, link-local and site-local;
- media probes are limited to per-platform CDN allow-lists;
- yt-dlp runs with only the relevant extractor enabled.

- **DNS pinning for every outbound connection the server starts:**
  - share-link resolution uses [guarded-fetch](https://github.com/vercel-labs/guarded-fetch)'s connector, which validates every resolved address inside the same DNS lookup the socket connects with, so a name cannot pass the check and then rebind to a private address;
  - ffprobe (media probes) connects through a short-lived local CONNECT proxy limited to the platform's CDN hosts on port 443, using the same validating lookup;
  - yt-dlp - including the FFmpeg downloads it starts itself - is routed through a long-lived local CONNECT proxy (`--proxy`) that accepts any hostname but only on port 443, refuses IP-literal targets and plain-HTTP proxy requests, and connects only to addresses that passed the same validation;
  - proxy variables (`no_proxy`, `http_proxy`, `https_proxy`, `all_proxy`) are removed from these child processes so they cannot bypass or replace the proxy.

  Regression tests run a local DNS server that rebinds names to private addresses, a real ffprobe tunnel and a `no_proxy` bypass attempt (`backend/tests/egress.test.ts`). The yt-dlp routing was checked against live TikTok, Instagram, Facebook and X downloads.

### Known limitations

These protections reduce SSRF risk substantially; they do not make SSRF impossible:

- **Public destinations are allowed.** yt-dlp may connect to any *public* HTTPS host that a platform's responses point it to (CDNs move between domains, so no fixed host list is enforced). A malicious or compromised platform response could therefore make the server fetch an arbitrary public URL, bounded by the job timeout and size limit. Internal and private addresses remain blocked.
- **Trust in DNS answers.** Addresses are classified from what the configured resolver returns; pinning guarantees the socket uses the checked address, but a public address that is in fact routed to an internal network by your infrastructure would not be recognised.
- **Operator opt-out.** `YTDLP_EGRESS_PINNING=off` (for deployments that must use their own outbound proxy) removes the yt-dlp protection; the share-link and probe protections stay on.
- **Cloud metadata endpoints on public addresses** (rare, provider-specific) are not recognised as special.
- The classification lists are maintained by hand and in guarded-fetch/ipaddr.js; new special-purpose ranges need updates.

## Process and file safety

- External programs (yt-dlp, FFmpeg, ffprobe) run without a shell, with argv arrays, timeouts and output caps.
- File paths come only from server-side job records and must be inside the job's directory.
- The API container runs as an unprivileged user under `tini`.

## Audit log

Account creation, username/role changes, password resets, disabling, re-enabling, deletion, session revocation, limit and settings changes, and administrator sign-ins (including failures) and sign-outs. It never stores passwords, hashes, tokens, cookies or secrets.

## Privacy

Stored: account data, sessions (hashed), per-job technical metadata (platform, status, timings, resolution, size, codecs) and transfer byte counts. Not stored: video files, links, titles, IP addresses. Optional retention limits: see [database.md](database.md#retention). Users see a notice that administrators can see their usage (counts, platforms, data volumes).
