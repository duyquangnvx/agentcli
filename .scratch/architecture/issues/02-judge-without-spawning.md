# 02: Judge conformance without a process for each case

Status: resolved

**What to build:** Split `packages/testkit/src/conformance.ts` into a plan module, a judge module and the orchestrating `checkConformance`, as decided in `../spec.md` under "Judge conformance without a process for each case". Move each pure-judge case from the spawn tests to table tests of `judge(check, exited, published)`. Test-first per judge: write its table, then move the judge.

- [x] `judge(check, exited, published) → Finding[]` covers every pure check, keyed by `CheckId`
- [x] Planning from `--schema` is a pure module with its own table tests
- [x] `checkConformance`'s public interface and its Findings are unchanged
- [x] Spawn tests remain only for open stdin, closed pipes, SIGTERM, the deadline, the output limit and following `next`
- [x] The testkit suite's runtime before and after is recorded in a comment on this ticket
- [x] `pnpm check` passes

## Comments

**Testkit suite runtime** (`pnpm exec vitest run packages/testkit/test`, other agents sharing the machine):

- Before, on `architecture` at 73b74f4: 87 tests in 248.5 s, load average 21.7 at the start and 27.9 at the end.
- After: 151 tests in 195.3 s, load average 8.9 at the start and 7.8 at the end. Of these, 78 are `judge` table rows in `test/judge.test.ts` and 19 are planning tests in `test/plan.test.ts`, which take under a second together; the spawn tests went from 81 to 48.

Wall time fell less than the spawn count because it is set by the slowest files, which stay: the deadline cases (10 s, and 40 s for a job), the killed-grandchild cases and `sigterm-grace.test.ts`. The lighter load on the second run also flatters it.

**Where the spawn tests ended up.** Besides the ticket's list (open stdin, closed pipes, SIGTERM, the deadline, the output limit, and the Framework Line before data under `2>&1`), some spawn tests stay because what they check is spawning itself, not a judge: the env and cwd each call gets, the guard's isolated call, a relative `PATH`, `PWD`/`OLDPWD`/`SHLVL`, the parallelism cap, `skip` naming no command, a binary whose `--schema` is not agentcli-shaped, and the runs against the kernel fixtures (`resource-cli`, `quoting-cli`, `job-cli`). The two tests "`--schema` runs once" and "the temporary folder is gone" were folded into "a binary that conforms".

**Design notes.** `judge` takes `published` (`{ schema, command }`) for every check except `help`, `usage-exit`, `stdout-json` and `no-ansi`, which an overload lets you call without it, because `help` and `usage-exit` also run against a binary with no agentcli `--schema`. `destructive-guard` judges two calls: a call carrying `--dry-run` is judged by its dryRun line, and one without it by being refused with `CONFIRMATION_REQUIRED`. Planning cannot produce a call that is neither. `CheckId`, `Failure` and `Finding` moved to `findings.ts` so that `judge.ts` and `plan.ts` do not import `conformance.ts`.
