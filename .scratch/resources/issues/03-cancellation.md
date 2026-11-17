# 03: Cancel on SIGINT and SIGTERM

Status: ready-for-agent

**What to build:** `ctx.signal` aborted by SIGINT or SIGTERM and passed to `create`, `run`, `plan` and `apply`; `ctx.fetch` combining it with its deadline and classifying a cancelled request as a missed deadline; `ABORT_GRACE_MS` then exit 130 or 143; a second signal exits at once; `dispose` runs within the grace. See `../spec.md`.

**Blocked by:** 01

- [ ] A GET in flight when SIGTERM arrives fails `UNAVAILABLE`; a POST fails `UNANSWERED`; both end stderr with the Error Line
- [ ] A command ignoring `ctx.signal` is ended after `ABORT_GRACE_MS` with exit 143, and its resources were disposed
- [ ] A second SIGINT exits 130 at once
- [ ] The testkit's checks still pass on the example CLI
- [ ] An `### Added` line in CHANGELOG
