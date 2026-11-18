# 09: Resources, scope and cancellation

Status: ready-for-agent

Blocked by: 07, 08

**What to build:** `resource.ts`, `scope.ts`, `uses` joins in `compile`, `replace`, `RunOptions.signal`, `main()`'s signal handlers, `ABORT_GRACE_MS`/`DISPOSE_GRACE_MS`, EPIPE-safe writes, the Framework Line before data under `2>&1`. See resources and output-under-pipes (ticket 01).

- [ ] Behaviours: Process behaviour
- [ ] Every checkbox of resources issues 01–03 that is not about setup
- [ ] A spawned CLI under `2>&1` writes logs, then the Framework Line, then the data
- [ ] An `## Unreleased` line in CHANGELOG when a caller or author notices the change
