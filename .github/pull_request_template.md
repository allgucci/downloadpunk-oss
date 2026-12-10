## What and why

<!-- What does this change, and which problem does it solve? Link the issue (e.g. "Fixes #123"). -->

## How it was tested

<!-- Commands you ran and what you checked manually (device / browser for UI changes). -->

- [ ] `npm test`, `npm run typecheck` (and `npm run lint` for the frontend) pass in every package I changed
- [ ] New behaviour is covered by tests
- [ ] UI changes were checked on a phone-sized screen (and on iPhone/Android if they touch saving or sharing)

## Checklist

- [ ] No secrets, tokens, cookies, personal data or private video links in code, tests, fixtures or screenshots
- [ ] Security protections are not weakened (URL allow-list, SSRF checks, rate limits, authentication, account isolation)
- [ ] Works only with content the user is entitled to save (no DRM, paywall or private-content bypass)
- [ ] Documentation updated (README, `docs/`, `.env.example`) where behaviour or configuration changed
- [ ] `CHANGELOG.md` updated under "Unreleased" for user-visible changes
