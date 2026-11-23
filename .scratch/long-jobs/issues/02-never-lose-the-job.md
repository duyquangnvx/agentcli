# 02: A signal or a failed check never loses the job

Status: resolved

Replaced by [the kernel spec](../../kernel/spec.md)'s slices, which built it.

**What to build:** SIGINT or SIGTERM while waiting ends the sleep, abandons a check in flight and returns the latest status with `next`, exit 0, within `ABORT_GRACE_MS`. A failure with no status seen ends as that failure. See `../spec.md`.

**Blocked by:** 01, `../../resources/issues/03-cancellation.md`

- [ ] SIGTERM during the sleep after a `running` check prints that status and `next`, exit 0, within `ABORT_GRACE_MS`
- [ ] SIGTERM during the second check prints the first check's status and `next`, exit 0
- [ ] SIGTERM during the first check fails as the cancelled request does, with its Error Line
- [ ] A check that throws a declared `failure` error ends the call with that Error Line
