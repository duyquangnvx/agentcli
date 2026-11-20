# 03: Two-call device flow and the token store

Status: resolved

Built by ../../auth-package/spec.md

**What to build:** `login` with the two-call device flow, `plan`, `next` repeating the call through the mechanism issue 01 chooses, and the outcomes in `../spec.md`; the token store in `<config folder>/auth/` with atomic writes and modes; the lock with `O_EXCL`, stale-lock takeover, `LOCK_WAIT_MS` and `ctx.signal`; `TOKEN_STORE_UNREADABLE` and `AUTH_PROVIDER_INVALID`; `auth` reading the stored set. Fake RFC 8628 server in tests.

**Blocked by:** 01, 02, ../../resources/issues/03-cancellation.md, and the ticket issue 01 names for `next`

- [ ] First `login` returns `pending` with `userCode`, `verificationUri` and `next` naming the same call, and no device code anywhere in stdout or stderr
- [ ] Second `login`, after the fake server approves, returns `signed-in`; `auth/` is 0700, also when it already existed as 0755, and `tokens.json` is 0600
- [ ] Second `login` before approval returns `pending` with the same codes once the wait ends, and on SIGTERM
- [ ] Polls are 5 s apart when the server sends no `interval`, and 5 s further apart after each `slow_down`, also across calls
- [ ] Two concurrent first `login` calls request one device code
- [ ] Two concurrent second `login` calls on one flow both return `signed-in` and store one set, though the fake server answers the later poll with `invalid_grant`
- [ ] `access_denied` fails `LOGIN_DENIED`; `expired_token` starts a new flow
- [ ] A token response without `expires_in` or `refresh_token` is stored, and `auth` uses it
- [ ] `login --dry-run` returns its `plan` and sends no request
- [ ] A lock file left by a dead pid does not block the next call; two calls taking over one stale lock at once never both hold it; a held lock fails `UNAVAILABLE` after `LOCK_WAIT_MS`
- [ ] A corrupt `tokens.json` fails `TOKEN_STORE_UNREADABLE` without any of its content on stderr; so does an unparseable token response, as `AUTH_PROVIDER_INVALID`
