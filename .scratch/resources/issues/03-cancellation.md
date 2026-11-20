# 03: Cancel on SIGINT and SIGTERM

Status: resolved

Replaced by [the kernel spec](../../kernel/spec.md)'s slices, which built it.

**What to build:** `RunOptions.signal`, aborted by `main()` on SIGINT or SIGTERM with handlers installed per call; `ctx.signal` passed to `create`, `run`, `plan` and `apply`; `ctx.fetch` combining it with its deadline and classifying a cancelled request as a missed deadline; the call's own outcome within `ABORT_GRACE_MS`, then `dispose` under its own grace and exit 130 or 143 with no Error Line; a second signal exits at once. See `../spec.md`.

**Blocked by:** 01, ../../testkit/issues/01-spawn-and-output-checks.md

- [x] With `cli.run(argv, { signal })` aborted mid-request, a GET fails `UNAVAILABLE` and a POST fails `UNANSWERED`, each ending stderr with its Error Line
- [x] A command ignoring `ctx.signal` returns exit 143 after `ABORT_GRACE_MS` with no Error Line, and its resources were disposed before it returned
- [x] A first SIGINT on the spawned binary, with a command ignoring the signal, exits 130 after the grace
- [x] A second SIGINT exits 130 at once
- [x] A signal during the first of two `create` calls starts no second `create` and disposes the first
- [ ] `create` receives an already aborted signal when the call was cancelled before it — superseded: the spec's "a signal before or between `create` calls starts no further `create`" wins (kernel 09), so a call cancelled before a `create` starts none; a `create` running when the signal fires sees `ctx.signal.aborted`.
- [ ] The testkit's checks still pass on the example CLI
- [x] An `### Added` line in CHANGELOG
