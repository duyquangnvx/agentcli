# 07: `print` alone points a failure back at a started job

Status: ready-for-agent

**Blocked by:** 01

**What to build:** Attach a started job's way back and the usage hint in one place, `print`, as decided in `../spec.md` under "`print` alone points a failure back at a started job". Behaviour stays as `job-way-back.test.ts` and `cancellation.test.ts` pin it.

- [ ] A status command rejecting `ctx.resume`'s input fails with the way back as its hint and no usage line (test first; it passes today and must keep passing)
- [ ] `JobStarted`, `failureOf`'s `way` and `outcome.started` are gone; `print` applies `startedFailure` from `mode.started`
- [ ] `Mode` carries the usage line; `failureOf` adds no hint
- [ ] `pnpm check` passes
