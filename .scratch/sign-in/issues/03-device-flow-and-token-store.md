# 03: Two-call device flow and the token store

Status: needs-info

**What to build:** `login` with the two-call device flow, `plan`, `next` repeating the call, and the outcomes in `../spec.md`; the token store in `<config folder>/auth/` with atomic writes and modes; the lock with `O_EXCL`, stale-lock takeover, `LOCK_WAIT_MS` and `ctx.signal`; `TOKEN_STORE_UNREADABLE` and `AUTH_PROVIDER_INVALID`; `auth` reading the stored set; `ctx.auth.rejected()` clearing it. Fake server in tests.

**Blocked by:** 02, ../../resources/issues/03-cancellation.md, and the ticket issue 01 names for `next` (`../../long-jobs/issues/03-write-job-resumes.md` or a `ctx.again` ticket)

- [ ] First `login` returns `pending` with `userCode`, `verificationUri` and `next` naming the same call, and no device code anywhere in stdout or stderr
- [ ] Second `login`, after the fake server approves, returns `signed-in`; `auth/` is 0700, also when it already existed as 0755, and `tokens.json` is 0600
- [ ] Second `login` before approval returns `pending` with the same codes once the wait ends (fake timers, or `--wait 0` if `login` is a Job Command), and on SIGTERM
- [ ] Two concurrent first `login` calls request one device code
- [ ] Two concurrent second `login` calls on one flow both return `signed-in` and store one set, though the fake server answers the later poll with `invalid_grant`
- [ ] `access_denied` fails `LOGIN_DENIED`; `expired_token` starts a new flow
- [ ] `login --dry-run` returns its `plan` and sends no request
- [ ] A lock file left by a dead pid does not block the next call; two calls taking over one stale lock at once never both hold it; a held lock fails `UNAVAILABLE` after `LOCK_WAIT_MS`
- [ ] A corrupt `tokens.json` fails `TOKEN_STORE_UNREADABLE` without any of its content on stderr; so does an unparseable token response, as `AUTH_PROVIDER_INVALID`
- [ ] After `ctx.auth.rejected()`, `login` starts a new flow instead of answering `signed-in`; a set stored by another call after the rejected token was read is kept
