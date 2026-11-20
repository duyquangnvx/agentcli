# 04: Refresh and a token the API rejects

Status: resolved

**What to build:**

- `auth`'s `create` refreshes a stored Token Set within `REFRESH_MARGIN_S` of expiry, under the lock, after reading it again.
- `token()` refreshes again in `run` or `apply` once past the margin.
- Every refresh outcome follows the sign-in spec.
- `await ctx.auth.rejected()` against the store gives `TOKEN_REJECTED`, or `AUTH_REQUIRED` when it is the second rejection in a row.

Every refresh path runs under the lock, with or without a cached access token. Record in the spec's Author API section how `token()` keeps from refreshing inside `plan`, whose `fetch` only reads.

See `../spec.md` (Token store and lock, Provider answers) and the sign-in spec (`auth` Resource, A token the API rejects).

**Blocked by:** 03

- [x] Behaviours: Refresh and rejection
- [x] `pnpm check` passes
- [x] An `## Unreleased` line in CHANGELOG
