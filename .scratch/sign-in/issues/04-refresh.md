# 04: Refresh the stored token

Status: needs-info

**What to build:** `auth`'s `create` refreshing a stored set near expiry under the lock, `token()` refreshing again in `run` or `apply`, and the refresh outcomes in `../spec.md`.

**Blocked by:** 03

- [ ] A set near expiry is refreshed in `create`, and the rotated refresh token is stored
- [ ] Two concurrent calls with an expired set send one refresh request, with or without a cached access token
- [ ] A refresh during a dry run succeeds; the command's `plan` still cannot POST
- [ ] `invalid_grant` fails `AUTH_REQUIRED` with a hint running `login`
- [ ] A lost connection or a 5xx on refresh fails `UNAVAILABLE`, retryable
