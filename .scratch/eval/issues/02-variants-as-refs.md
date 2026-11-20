# 02: Variants as git refs

Status: resolved

Built by [the eval package spec](../../eval-package/spec.md), which records where the build departs from this ticket.

**What to build:** `--ref` given more than once builds each ref in a temporary worktree and runs the same tasks on each; the framework and example CLI come from the ref, the harness, tasks and fixtures from the checkout. The report compares refs and says "B beats A" only where the spec's rule holds. See `../spec.md`.

**Blocked by:** 01

- [x] `pnpm eval --ref main --ref <branch> --runs <N>` runs task 2 on both and the report shows them side by side
- [x] A ref whose example CLI differs from the checkout's runs its own example
- [x] The report concludes "B beats A" on calls or tokens only where a task's ranges do not overlap, and on completion only where per-repeat passed counts do not overlap, marking a completion-only result with fewer than 10 repeats as not enough for an ADR
- [x] The temporary worktrees are removed after the run
