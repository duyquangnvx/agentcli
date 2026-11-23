# 07: `print` alone points a failure back at a started job

Status: resolved

**Blocked by:** 01

**What to build:** Attach a started job's way back and the usage hint in one place, `print`, as decided in `../spec.md` under "`print` alone points a failure back at a started job". Behaviour stays as `job-way-back.test.ts` and `cancellation.test.ts` pin it.

- [x] A status command rejecting `ctx.resume`'s input fails with the way back as its hint and no usage line (test first; it passes today and must keep passing)
- [x] `JobStarted`, `failureOf`'s `way` and `outcome.started` are gone; `print` applies `startedFailure` from `mode.started`
- [x] `Mode` carries the usage line; `failureOf` adds no hint
- [x] `pnpm check` passes
