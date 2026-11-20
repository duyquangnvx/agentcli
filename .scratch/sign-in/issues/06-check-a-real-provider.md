# 06: Check a real provider against the implementation

Status: ready-for-human
Type: prototype

**Question:** Does a real RFC 8628 provider (ztask's sign-in) work with `oauth(...)` as built, and where does it differ from the fake server? A person registers the client and approves the sign-in; a throwaway fixture CLI runs `login`, an API call, a refresh and `logout` against it.

- [ ] Device authorization and polling, including `slow_down` if it can be provoked
- [ ] What a second poll of an approved device code answers, which the concurrent-poll rule relies on
- [ ] Response content type, and whether requests need `Accept: application/json`
- [ ] Refresh: whether a refresh token is issued, rotated, and how long it lives
- [ ] Revocation, and what a revoked token's next API call answers (401 `invalid_token`)
- [ ] Every endpoint it publishes is `https://`, which `oauth()` requires
- [ ] Its access tokens are RFC 6750 `b64token` and its `token_type` is `Bearer`, else `login` and refresh fail `AUTH_PROVIDER_INVALID`
- [ ] Its error answers use the registered OAuth codes, the only ones `details.error` carries
- [ ] Revocation accepts `token_type_hint` and `client_id` with no client secret (RFC 7009)

**Done when:** the answer is appended under `## Answer`; a difference the RFCs allow becomes a fake-server case and a test, and one they do not is recorded as unsupported.

Built against the [auth package spec](../../auth-package/spec.md), whose Author API records what the build settled.

**Blocked by:** ../../auth-package/issues/04-refresh-and-rejected.md
