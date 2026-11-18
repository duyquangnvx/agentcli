# 10: Job Commands

Status: ready-for-agent

Blocked by: 09

**What to build:** `job.ts` with the clock seam, `Shape` `readJob` and `writeJob`, `--wait`, `ctx.resume`, joins with `resume`, `job: { resume }` in `--schema`, "still running" on a TTY. See long-jobs and ADR 0012.

- [ ] Every decision under long-jobs Declaring, Waiting, Never losing the job and `next` has a test on a fixture CLI with a fake server and a fake clock
- [ ] An `## Unreleased` line in CHANGELOG when a caller or author notices the change
