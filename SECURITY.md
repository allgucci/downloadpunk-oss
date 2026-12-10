# Security policy

## Reporting a vulnerability

**Please do not open a public issue for security problems.**

Report vulnerabilities privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability** ([GitHub's private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)).

Please include the affected version or commit, steps to reproduce, the impact you expect, and whether the issue is already public. Do not include real user data, passwords, tokens or cookies; use a local test instance.

What to expect:

- acknowledgement within 7 days;
- an assessment and, where valid, a fix or mitigation plan within 30 days (critical issues sooner);
- credit in the release notes if you wish.

## Supported versions

Security fixes are made on the latest release and the `main` branch.

## Scope

In scope: the API (`backend/`), the PWA and administrator portal (`frontend/`), the Docker and Compose configuration, and the documentation's security guidance. Examples: authentication or authorisation bypass, account isolation failures, SSRF, injection, path traversal, secrets exposure, rate-limit bypass, XSS.

Out of scope: vulnerabilities in third-party platforms or in yt-dlp/FFmpeg themselves (report those upstream), denial of service through sheer request volume, findings that require a malicious administrator, and missing hardening on instances whose operators changed the documented defaults.

## For operators

- Keep `SESSION_SECRET`, `DATABASE_URL`, `ADMIN_BOOTSTRAP_PASSWORD_HASH` and any cookie variables out of version control and logs.
- Serve the app over HTTPS and set `TRUST_PROXY_HOPS` to match your proxies.
- Update regularly (yt-dlp, base images and npm dependencies; Dependabot is configured).
- See [docs/authentication.md](docs/authentication.md) for the security model.
