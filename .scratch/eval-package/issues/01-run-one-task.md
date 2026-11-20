# 01: The eval CLI runs task 2 on the checkout

Status: ready-for-agent

**What to build:**

1. Create the private `packages/eval` workspace package. It is not in the release script and not in `test:pack`. Add a root `pnpm eval` script running its CLI on the kernel's source, and add the package to the root typecheck.
2. The eval CLI, built on agentcli, with a `run` command (`write`):
   - its `plan` is the batch and the estimate;
   - `--runs` must match the plan, else `RUNS_MISMATCH`;
   - `--task`, `--model`, `--parallel` and `--repeats` flags;
   - `CLAUDE_CODE_OAUTH_TOKEN` declared.
3. Runs:
   - one isolated `claude -p` per run, in its own process group, with a temporary folder, `HOME` and `TODO_FILE`;
   - `RUN_TIMEOUT_MS`;
   - `error` for a rate limit or a bad init event;
   - at most `--parallel` at a time.
4. Reading the stream: Bash and Read calls, tokens, the init event.
5. Task 2's prompt, fixture and predicate, and the report in the package's results folder.
6. The fake `claude` for tests.

See `../spec.md` (Package, Runs, Tasks, Scoring and reports) and the eval spec (Running, Scoring).

**Blocked by:** none

- [ ] Behaviours: Running
- [ ] `pnpm check` passes and does not run the eval
