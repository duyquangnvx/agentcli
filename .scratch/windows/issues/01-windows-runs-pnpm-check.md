# 01: The Windows CI job runs pnpm check

Status: needs-triage

**What to build:**

1. Make the Windows job in `.github/workflows/check.yml` run `pnpm check`, without the `eval-runs` project. Give the reason beside the exclusion: the eval is POSIX-only (it hard-codes `/usr/bin`, and Windows temp sits under the home folder that holds `.claude/`, so `RUN_FOLDER_UNSAFE`).
2. Skip on win32 every `spawned` suite that calls `checkConformance`, pointing to the testkit's win32 rejection. These are the testkit suites, `examples/todo`, `examples/github` and `auth/conformance`. On 2026-11-24 these gave 50 failures, all of them the guard at `src/testkit/conformance.ts:67`. The two assertions that expect another rejection (`/Cannot run/`, `skip names "mkae"`) skip too.
3. In `packages/agentcli/docs/contract.md`, state that the signal section (exit 130/143, the grace) is POSIX-only, since `child.kill()` on Windows is TerminateProcess. Point the 7 `testWithSignals` skips in `test/process.test.ts` there.
4. Rewrite AGENTS.md's line on the Windows subset ("suites that spawn real processes cannot run").

Tickets 02–05 remove the skips that point at `.scratch/windows/`. Until they land, those tests stay skipped, so this job is green.

- [x] The Windows job runs `pnpm check` and passes
- [x] Every win32 skip added here names the decision it rests on
- [x] `contract.md` and AGENTS.md updated

## Comments

- Review found the three conformance skips (`auth/conformance`, `examples/todo`, `examples/github`) had lost their pointer: `pnpm fix` drops a disable directive above an inline `test.skipIf`. Each is now a named `testWithTestkit` wrapper whose directive names the testkit's win32 rejection.
