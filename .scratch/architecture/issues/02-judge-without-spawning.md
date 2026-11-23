# 02: Judge conformance without a process for each case

Status: ready-for-agent

**What to build:** Split `packages/testkit/src/conformance.ts` into a plan module, a judge module and the orchestrating `checkConformance`, as decided in `../spec.md` under "Judge conformance without a process for each case". Move each pure-judge case from the spawn tests to table tests of `judge(check, exited, published)`. Test-first per judge: write its table, then move the judge.

- [ ] `judge(check, exited, published) → Finding[]` covers every pure check, keyed by `CheckId`
- [ ] Planning from `--schema` is a pure module with its own table tests
- [ ] `checkConformance`'s public interface and its Findings are unchanged
- [ ] Spawn tests remain only for open stdin, closed pipes, SIGTERM, the deadline, the output limit and following `next`
- [ ] The testkit suite's runtime before and after is recorded in a comment on this ticket
- [ ] `pnpm check` passes
