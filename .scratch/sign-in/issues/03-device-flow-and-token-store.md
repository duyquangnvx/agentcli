# 03: Two-call device flow and the token store

Status: needs-info

**What to build:** `login` with the two-call device flow, `plan`, `next` repeating the call, and the outcomes in `../spec.md`; the token store in `<config folder>/auth/` with atomic writes and modes; the lock with stale-lock takeover, `LOCK_WAIT_MS` and `ctx.signal`; `TOKEN_STORE_UNREADABLE` and `AUTH_PROVIDER_INVALID`; `auth` reading the stored set. Fake server in tests.

**Blocked by:** 02, ../../resources/issues/03-cancellation.md, ../../long-jobs/issues/01-read-job-waits.md

- [ ] First `login` returns `pending` with `userCode`, `verificationUri` and `next` naming the same call, and no device code anywhere in stdout or stderr
- [ ] Second `login`, after the fake server approves, returns `signed-in`; `auth/` is 0700, also when it already existed as 0755, and `tokens.json` is 0600
- [ ] Second `login` before approval returns `pending` with the same codes once the wait ends, and on SIGTERM
- [ ] Two concurrent first `login` calls request one device code
- [ ] `access_denied` fails `LOGIN_DENIED`; `expired_token` starts a new flow
- [ ] `login --dry-run` returns its `plan` and sends no request
- [ ] A lock file left by a dead pid does not block the next call; a held lock fails `UNAVAILABLE` after `LOCK_WAIT_MS`
- [ ] A corrupt `tokens.json` fails `TOKEN_STORE_UNREADABLE` without any of its content on stderr; so does an unparseable token response, as `AUTH_PROVIDER_INVALID`
