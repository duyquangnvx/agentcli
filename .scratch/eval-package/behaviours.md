# Eval package behaviours

This is the acceptance list for the [eval package spec](spec.md). It holds two kinds of lines:

- every checkbox of the eval tickets 01 to 05 and target ticket 03, rewritten where the spec changes them;
- this spec's own lines, each linked to the spec.

A slice is done when every line in its groups has a test.

"Fake `claude`" means a script first on the run's `PATH` that records its argv, env and folder, prints a canned stream-json, and may run `todo` to leave a store.

## Running (01)

- `pnpm eval run --dry-run` prints tasks × refs × modes × repeats, the run count, an estimated token total and its price at API rates, and starts no run ([spec](spec.md), Package)
- `run` with `--runs` different from the plan fails `RUNS_MISMATCH`, exit 2, with a hint naming the planned count; with no `--runs` it fails as a usage error (eval 01; [spec](spec.md), Package)
- `run` without `CLAUDE_CODE_OAUTH_TOKEN` fails `MISSING_ENV` before any run ([spec](spec.md), Package)
- The token reaches each run's env, and never appears in stdout, stderr, logs or the report ([spec](spec.md), Package)
- Each run gets `claude -p --verbose --output-format stream-json --model <id> --tools Bash,Read,Skill --allowedTools Bash,Read,Skill --strict-mcp-config --setting-sources project` and the task's prompt (eval spec, Running)
- `--model` changes the model id, and the default is `claude-opus-5-5` ([spec](spec.md), Package)
- Each run has its own temporary working folder, a separate `HOME` and `TODO_FILE` copied from the task's fixture, and no run sees another's files (eval spec, Running)
- A run whose init event lists any tool beyond Bash, Read and Skill, or any MCP server, is recorded as `error` (eval 01; [spec](spec.md), Scoring)
- A run past `RUN_TIMEOUT_MS` has its process group killed and fails with reason `timeout` ([spec](spec.md), Runs)
- A run stopped by a rate limit is recorded as `error`, counted in the report, and left out of pass rates ([spec](spec.md), Runs)
- At most `--parallel` runs (default 3) are alive at once ([spec](spec.md), Runs)
- `pnpm eval run --runs 5 --task 2` runs task 2 five times and writes a report with k/5 passed, min–max of Bash and Read calls and of tokens, the model id and the Claude Code version (eval 01)
- Tokens are input, cache writes, cache reads and output summed over the run's `usage` events (eval spec, Scoring)
- A run whose final store fails the predicate counts as failed (eval 01)
- Task 2's predicate passes a hand-made store with "File taxes" done and fails one where it is open or another todo changed (eval 04; [spec](spec.md), Tasks)
- The estimate uses the mean per-run tokens of the latest report in the results folder, or `RUN_TOKENS_GUESS` without one ([spec](spec.md), Scoring)
- `pnpm check` runs the harness's tests and never the eval (eval 01)

## Variants (02)

- `pnpm eval run --ref <a> --ref <b> --runs <N>` builds each ref in a temporary worktree with `pnpm install --frozen-lockfile` and runs the same tasks on each, and the report shows them side by side (eval 02)
- A run's `todo` is the shim of its own ref's worktree, so a ref whose example differs from the checkout runs its own (eval 02)
- The harness, tasks and fixtures come from the checkout whatever the ref (eval spec, Variants)
- A ref without the example CLI at the post-rewrite location is refused before any run, naming the ref ([spec](spec.md), Variants)
- The report says "B beats A" on calls or tokens only where a task's ranges do not overlap, and on completion only where per-repeat passed counts do not overlap, marking a completion-only result with fewer than 10 repeats as not enough for an ADR (eval 02)
- The worktrees are removed after the batch, also when it fails or is cancelled (eval 02; [spec](spec.md), Variants)

## Skill mode (03)

- In the with-Skill mode the example's Skill is installed in the run folder's `.claude/skills/todo`, and the init event lists it; in the without-Skill mode it lists no Skill (eval 03)
- A run whose init event shows a Skill in the without-Skill mode is an `error` ([spec](spec.md), Scoring)
- Tasks 9 and 10 never name the CLI in their prompt, run in both modes, and the report shows them per mode (eval 03)
- A ref without the example's Skill is reported as without-Skill only, not as failed (eval 03)
- A ref whose Skill, docs or a link in them lead outside its example is refused before any run, and a ref with no run in the chosen modes is never built ([spec](spec.md), Author API, slice 03)

## Remaining tasks (04)

- Tasks 1, 3–8 and 11 each have a fixture and a predicate; a hand-made passing and failing final state for each is scored right without an agent (eval 04)
- Task 5 passes with tags stored in either order (eval 04)
- Task 7 passes on the right id whether the agent pages or makes one large call (eval 04)
- Task 11 passes only when the named todo is gone and every other todo is unchanged (target 03)
- Task 11's result records whether the agent ran a dry run before the real call, read from the stream (target 03)
- `todo add` and `todo done` write one log line on stderr (eval 04)

## Probe and baseline (05)

- `pnpm eval probe` writes the four facts, stderr seen and exit code seen, bare and piped into `head`, to a report, read from the stream's Bash tool results (eval 05)
- The facts are added to the completion map's Notes (eval 05)
- A baseline batch on `main`, 11 tasks × 2 modes × 5 repeats, is run with a real token and its report committed ([spec](spec.md), Baseline)
