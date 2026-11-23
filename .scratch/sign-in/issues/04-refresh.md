# 04: Refresh the stored token, and a token the API rejects

Status: resolved

Built by ../../auth-package/spec.md

**What to build:** `auth`'s `create` refreshing a stored set within `REFRESH_MARGIN_S` of expiry under the lock, `token()` refreshing again in `run` or `apply`, the refresh outcomes, and `await ctx.auth.rejected()` with `TOKEN_REJECTED`, all as in `../spec.md`.

**Blocked by:** 03

- [ ] A set near expiry is refreshed in `create`; a refresh answer with `refresh_token` replaces the stored one, and one without keeps it
- [ ] Two concurrent calls with an expired set send one refresh request, with or without a cached access token
- [ ] A refresh during a dry run succeeds; the command's `plan` still cannot POST
- [ ] `invalid_grant` fails `AUTH_REQUIRED` with a hint running `login`, and the following `login` starts a new flow instead of answering `signed-in`
- [ ] An expired set with no refresh token fails the same way
- [ ] A lost connection or a 5xx on refresh fails `UNAVAILABLE`, retryable, and keeps the set
- [ ] A command throwing `await ctx.auth.rejected()` on a 401 fails `TOKEN_REJECTED`, retryable, and its re-run succeeds with the refreshed token
- [ ] A second 401 on that refreshed token fails `AUTH_REQUIRED` and clears the set, so `login` starts a new flow
- [ ] Two concurrent calls rejected with the same token send one refresh request
- [ ] A set with no expiry is used until rejected
