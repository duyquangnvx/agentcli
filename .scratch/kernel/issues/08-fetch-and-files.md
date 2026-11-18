# 08: ctx.fetch and openFile

Status: ready-for-agent

Blocked by: 06

**What to build:** `fetch.ts` (one send under a deadline, ADR 0004 classes, `Retry-After`), `files.ts` (`openFile`, Content-Length), Blob output. See ADR 0004.

- [x] Behaviours: ctx.fetch and openFile
- [x] An `## Unreleased` line in CHANGELOG when a caller or author notices the change

Deferred:

- 09: `ctx.signal` combined with `ctx.fetch`'s deadline, and a phase-aware `fetch` for a Resource's `create` (`createFetch` plus `readOnly` while `plan` runs).
