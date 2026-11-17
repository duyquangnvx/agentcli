# 02: Variants as git refs

Status: ready-for-agent

**What to build:** `--ref` given more than once builds each ref in a temporary worktree and runs the same tasks on each; the framework and example CLI come from the ref, the harness, tasks and fixtures from the checkout. The report compares refs and says "B beats A" only where the spec's rule holds. See `../spec.md`.

**Blocked by:** 01

- [ ] `pnpm eval --ref main --ref <branch> --runs <N>` runs task 2 on both and the report shows them side by side
- [ ] A ref whose example CLI differs from the checkout's runs its own example
- [ ] The report concludes "B beats A" on calls or tokens only where a task's ranges do not overlap, and on completion only where per-repeat passed counts do not overlap, marking a completion-only result with fewer than 10 repeats as not enough for an ADR
- [ ] The temporary worktrees are removed after the run
