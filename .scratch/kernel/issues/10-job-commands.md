# 10: Job Commands

Status: ready-for-agent

Blocked by: 09

**What to build:** `job.ts` with the clock seam, `Shape` `readJob` and `writeJob`, `--wait`, `ctx.resume`, joins with `resume`, `job: { resume }` in `--schema`, "still running" on a TTY. See long-jobs and ADR 0012.

- [x] Every decision under long-jobs Declaring, Waiting, Never losing the job and `next` has a test on a fixture CLI with a fake server and a fake clock (`test/job-command.test.ts`; a real SIGTERM while waiting in `test/process.test.ts`)
- [x] An `## Unreleased` line in CHANGELOG when a caller or author notices the change
- [x] Deferred from 05: `next` without `cursor` for a job, `still running: <command>` on a TTY, and `{"next":{"command","cursor"?}}` in the output contract
- [x] Deferred from 09: a Job Command's cancelled call leading back to the job through `next` or its hint, and a write job's scope shared with its `resume`
- [x] `docs/how-to/add-a-long-running-command.md`, and ADR 0012 `accepted`

Deferred:

- Testkit port: the `job-wait` check (read jobs with `--wait 0`, write jobs only with `--dry-run`, each within `JOB_WAIT_DEADLINE_MS`, a `next` naming a read job in `--schema`) and appending `--wait 0` to every Job Command it runs: done in [testkit-package 05](../../testkit-package/issues/05-jobs-framework-line-docs.md).
- Docs-lint port: the how-to's snippets pass `checkDocs`: dropped, since docs-lint is `wontfix` ([testkit-package spec](../../testkit-package/spec.md)). They were type-checked and run by hand.
- Eval: whether the 600 s default should drop for harnesses that kill a long command (ADR 0012), with the harness tasks.

The example CLI has no Job Command, as the long-jobs spec decides. Decisions are recorded under Author API in `../spec.md` (slice 10).
