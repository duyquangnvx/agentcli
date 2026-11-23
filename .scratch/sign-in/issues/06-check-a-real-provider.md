# 06: Check a real provider against the implementation

Status: resolved
Type: prototype

**Provider:** GitHub, decided 2026-11-21: its device flow needs no client secret and anyone can register a GitHub App. The Maintainer registers one (Device Flow enabled, no permissions) and approves the sign-in; `examples/github` ([auth-package issue 07](../../auth-package/issues/07-github-example.md)) is the CLI. GitHub answers its errors with 200 ([auth-package issue 06](../../auth-package/issues/06-error-answers-with-200.md)), and its docs name both `expired_token` and `token_expired`, which the run settles.

**Question:** Does a real RFC 8628 provider work with `oauth(...)` as built, and where does it differ from the fake server? The Maintainer registers the App and approves the sign-in; `gh-agent` runs `auth login`, `whoami`, a refresh and `auth logout` against it.

- [x] The App has user-token expiration on, so a refresh can be seen
- [x] Device authorization and polling with `gh-agent auth login`, errors answered with 200, including `slow_down` if it can be provoked
- [x] Which codes GitHub really sends for an expired device code, a reused (already approved) device code, and a rotated refresh token; auth reads `token_expired`, `incorrect_device_code` and `bad_verification_code` as `expired_token`, and `bad_refresh_token` as `invalid_grant`
- [x] Response content type with `Accept: application/json`, which the package always sends
- [x] Refresh: the access token lives 8 hours and the refresh token 6 months, and each refresh rotates both
- [x] `whoami` sends `Authorization: Bearer` with the `ghu_` token, and its `token_type` is `bearer`
- [x] Revocation: `logout` only clears; after the user revokes the app's authorization in GitHub settings, the next `whoami` gets 401 Bad credentials
- [ ] A wrong client ID, or Device Flow off on the App, fails `AUTH_PROVIDER_INVALID` with the hint to check both

**Done when:** the answer is appended under `## Answer`; a difference the RFCs allow becomes a fake-server case and a test, and one they do not is recorded as unsupported.

Built against the [auth package spec](../../auth-package/spec.md), whose Author API records what the build settled.

**Blocked by:** ../../auth-package/issues/07-github-example.md, and the Maintainer's GitHub App client ID

## Answer

Checked 2026-11-22 against GitHub with the GitHub App `Iv23liiQgt62Id4gZsHg` (Device Flow and user-token expiration on), running `examples/github` at 81bc806. Every result below was seen against GitHub.

- Device authorization and polling follow RFC 8628, except that errors come with HTTP 200 (handled by d92735c). `verification_uri_complete` is not sent.
- The approved `login` stored a `ghu_` access token expiring in 8 h and a `ghr_` refresh token; `whoami` returned the user.
- A forced refresh with a valid `ghr_` worked without a client secret, rotated both tokens and gave a new 8 h expiry.
- The old `ghu_` then got 401 from `GET /user`; sent through `GITHUB_TOKEN`, that gave `AUTH_REQUIRED` naming the variable.
- A refresh with an already-rotated `ghr_` answered 200 `incorrect_client_credentials`, not the documented `bad_refresh_token`. Handled by 81bc806: on the refresh grant it is read as `invalid_grant`.
- An expired device code answered 200 `expired_token`; `token_expired` was not seen.
- Polling a device code another poller had already redeemed answered 200 `slow_down` on every poll, its `interval` growing to 75 s over 10 minutes, after which GitHub answered HTTP 500 with an HTML page. Handled by 81bc806: `login` checks the store on `authorization_pending` and `slow_down`.
- After the user revoked the app's authorization in GitHub settings, `whoami` failed `AUTH_REQUIRED` "The stored sign-in can no longer be used." and cleared the set; the next call said "Not signed in.", and `auth status` read `signedIn: false`.
- Not checked: whether `slow_down` can be provoked on a live, unredeemed code; what device authorization answers with Device Flow disabled or a wrong client ID, so that box stays unticked; rate limits.

The RFC departures that became fake-server cases, in the auth tests' GitHub mode (`packages/auth/test/provider.ts`) and in `examples/github/test/fake-github.ts`: errors answered with 200, `slow_down` carrying a new `interval`, `incorrect_client_credentials` for a rotated refresh token, and `slow_down` for a redeemed device code. GitHub's documented `bad_refresh_token`, `token_expired`, `incorrect_device_code` and `bad_verification_code` are still read as aliases, though this check did not see them.
