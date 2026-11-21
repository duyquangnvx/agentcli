# 06: Check a real provider against the implementation

Status: ready-for-human
Type: prototype

**Provider:** GitHub, decided 2026-11-21: its device flow needs no client secret and anyone can register a GitHub App. The Maintainer registers one (Device Flow enabled, no permissions) and approves the sign-in; `examples/github` ([auth-package issue 07](../../auth-package/issues/07-github-example.md)) is the CLI. GitHub answers its errors with 200 ([auth-package issue 06](../../auth-package/issues/06-error-answers-with-200.md)), and its docs name both `expired_token` and `token_expired`, which the run settles.

**Question:** Does a real RFC 8628 provider work with `oauth(...)` as built, and where does it differ from the fake server? The Maintainer registers the App and approves the sign-in; `gh-agent` runs `auth login`, `whoami`, a refresh and `auth logout` against it.

- [ ] The App has user-token expiration on, so a refresh can be seen
- [ ] Device authorization and polling with `gh-agent auth login`, errors answered with 200, including `slow_down` if it can be provoked
- [ ] Which codes GitHub really sends for an expired device code, a reused (already approved) device code, and a rotated refresh token; auth reads `token_expired`, `incorrect_device_code` and `bad_verification_code` as `expired_token`, and `bad_refresh_token` as `invalid_grant`
- [ ] Response content type with `Accept: application/json`, which the package always sends
- [ ] Refresh: the access token lives 8 hours and the refresh token 6 months, and each refresh rotates both
- [ ] `whoami` sends `Authorization: Bearer` with the `ghu_` token, and its `token_type` is `bearer`
- [ ] Revocation: `logout` only clears; after the user revokes the app's authorization in GitHub settings, the next `whoami` gets 401 Bad credentials
- [ ] A wrong client ID, or Device Flow off on the App, fails `AUTH_PROVIDER_INVALID` with the hint to check both

**Done when:** the answer is appended under `## Answer`; a difference the RFCs allow becomes a fake-server case and a test, and one they do not is recorded as unsupported.

Built against the [auth package spec](../../auth-package/spec.md), whose Author API records what the build settled.

**Blocked by:** ../../auth-package/issues/07-github-example.md, and the Maintainer's GitHub App client ID
