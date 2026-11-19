# 09: Resources, scope and cancellation

Status: ready-for-agent

Blocked by: 07, 08

**What to build:** `resource.ts`, `scope.ts`, `uses` joins in `compile`, `replace`, `RunOptions.signal`, `main()`'s signal handlers, `ABORT_GRACE_MS`/`DISPOSE_GRACE_MS`, EPIPE-safe writes, the Framework Line before data under `2>&1`. See resources and output-under-pipes (ticket 01).

- [x] Behaviours: Process behaviour (`test/process.test.ts` on a spawned fixture CLI: closed stdout, closed stderr, a failure with either closed, real exit codes; `test/main.test.ts`)
- [x] Every checkbox of resources issues 01–03 that is not about setup, except those deferred below (`test/resources.test.ts`, `test/cancellation.test.ts`, `test/process.test.ts`)
- [x] A spawned CLI under `2>&1` writes logs, then the Framework Line, then the data, with a log large enough to fill the pipe
- [x] An `## Unreleased` line in CHANGELOG when a caller or author notices the change

Deferred:

- Testkit port: the `framework-line-first` check and "a fake binary that writes `next` after the data fails it" (output-under-pipes 01), and "the testkit's checks still pass on the example CLI" (resources 03): done in [testkit-package 05](../../testkit-package/issues/05-jobs-framework-line-docs.md).
- Docs-lint port: "the how-to's commands pass `checkDocs`" (resources 02): dropped, since docs-lint is `wontfix` ([testkit-package spec](../../testkit-package/spec.md)). The how-to's snippets were type-checked and its test run by hand.
- 10: a Job Command's cancelled call leading back to the job through `next`, and a write job's scope shared with its `resume`.
- v1: the cancellation rule in `docs/contract.md`, which does not exist yet; ADR 0011 and ADR 0006 state it meanwhile.

Decisions are recorded under Author API in `../spec.md` (slice 09). "`create` receives an already aborted signal when the call was cancelled before it" (resources 03) contradicts the spec's "a signal before or between `create` calls starts no further `create`"; the spec wins.
