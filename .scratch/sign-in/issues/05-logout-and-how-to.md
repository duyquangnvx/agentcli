# 05: `logout`, `status`, the how-to and the eval task

Status: resolved

Built by ../../auth-package/spec.md

**What to build:** `logout` with its `plan` and `apply`, and `status`, as in `../spec.md`; the how-to "Sign in to an API"; `login`, `logout` and `status` in the example CLI against a fake provider the eval harness starts as its own process, and the eval task for the two-call flow. ADR 0013 moves to `accepted`.

**Blocked by:** 04, 06, ../../docs-lint/issues/01-fenced-blocks.md, ../../eval/issues/04-remaining-tasks.md

- [ ] `logout --dry-run` returns `{ revoke, clear }` and sends no request
- [ ] `logout` revokes and clears both files; run twice, it succeeds twice
- [ ] With no refresh token stored, `logout` revokes the access token
- [ ] A failed revocation is logged and the store is still cleared; a damaged store is cleared without revoking
- [ ] `status` reads `signedIn: false` signed out and with only a pending flow, `source: "store"` with `expiresAt` after `login`, and `source: "env"` with `tokenEnv` set; it sends no request, and nothing it prints holds a token
- [ ] `status` on a damaged store fails `TOKEN_STORE_UNREADABLE`
- [ ] The how-to's commands pass `checkDocs`
- [ ] The eval has a task with a fake provider approving after a delay, scored on tokens stored and calls taken
- [ ] An `### Added` line in CHANGELOG for sign-in
