# Eval package

Status: ready-for-human

This spec builds the eval as a private workspace package. The design was grilled on 2026-11-20. Domain terms are defined in [GLOSSARY.md](../../GLOSSARY.md); design vocabulary comes from the `codebase-design` skill.

Fixed inputs, not reopened:

- the [eval spec](../eval/spec.md);
- the eval parts of [output-under-pipes](../output-under-pipes/spec.md) and [target](../target/spec.md) (its ticket 03);
- ADRs 0006 and 0014, and the completion map's Notes and Decisions.

This spec records only where the build departs from those inputs, what it settles that they left open, and the slices. Where it is silent, the eval spec holds.

## Problem Statement

Several of agentcli's decisions rest on how a real agent behaves, not on reasoning:

- the shape of a List Command's result;
- whether logs belong on stderr off a TTY;
- whether a Skill's description makes an agent reach for the CLI;
- whether an agent finds the dry run and `--confirm` of a destructive command.

The eval that would settle them was specified before the kernel rewrite and never built. The output-under-pipes variants and the 1.0 gate both wait on it. Without it, a choice between two Variants of agentcli is a guess.

## Solution

`pnpm eval` runs Claude Code headless on a fixed set of Eval Tasks against the example `todo` CLI. Every run is isolated from the Maintainer's own settings, MCP servers and Skills. Each Variant is a git ref built in its own worktree, and each task is run with and without the example's Skill. The eval scores every run by the final store and the agent's answer, then writes a report:

- k/n passed per task;
- min–max of calls and of tokens;
- a "B beats A" verdict only where the ranges do not overlap.

A run spends subscription quota, so a run without `--runs` equal to the planned count only prints the plan and its estimated cost. The package is private, never published, and never runs in `pnpm check`; only its own tests do. The sprint ends with one baseline run on `main`, committed as a report.

## User Stories

Maintainer: whoever builds agentcli. Agent: the Claude Code run under test.

### Running

1. As a Maintainer, I want `pnpm eval run --dry-run` to print the run count and an estimate of tokens and their price at API rates, so that I know what a run spends before it starts.
2. As a Maintainer, I want `pnpm eval run` to refuse unless `--runs` equals the planned count, with a hint naming that count, so that I never start a large batch by accident.
3. As a Maintainer, I want to choose tasks, refs, modes and repeats with flags, so that I run only what a decision needs.
4. As a Maintainer, I want Opus 5.5 by default and `--model` to change it, so that the eval measures the model my agents use and can compare others.
5. As a Maintainer, I want the eval to fail at once when `CLAUDE_CODE_OAUTH_TOKEN` is missing, so that a batch never starts without credentials.
6. As a Maintainer, I want the token passed only to each run's environment and never printed, so that it never reaches a report or a log.
7. As a Maintainer, I want `--parallel <n>`, default 3, so that a batch of 150 runs finishes in an evening without hitting rate limits.
8. As a Maintainer, I want a run stopped by a rate limit recorded as `error` and left out of scoring, so that quota trouble never reads as an agent failure.
9. As a Maintainer, I want each run killed after 10 minutes and counted as failed with reason `timeout`, so that a looping agent cannot stall a batch.
10. As a Maintainer, I want each run in its own temporary folder, with its own `HOME` and `TODO_FILE`, so that runs never see each other or my machine.
11. As a Maintainer, I want each run to see only Bash, Read and Skill, and none of my MCP servers, settings or Skills, so that the result measures agentcli and not my setup.
12. As a Maintainer, I want the prompt to state the task and "use the `todo` CLI" but never how, so that the eval measures discovery through `--help`, `--schema` and the Skill.

### Variants

13. As a Maintainer, I want `--ref` given more than once to build each ref in a temporary worktree and run the same tasks on each, so that I compare two versions of agentcli on equal terms.
14. As a Maintainer, I want the harness, tasks and fixtures to come from my checkout and the framework, example CLI and Skill from the ref, so that only the Variant differs.
15. As a Maintainer, I want a ref older than the kernel rewrite refused before any run, with a clear message, so that I don't spend quota on a run that cannot work.
16. As a Maintainer, I want the worktrees removed after the batch, however it ends, so that my repo stays clean.

### Modes and tasks

17. As a Maintainer, I want every task run with the example's Skill installed as a project Skill and without it, so that I see what the Skill adds.
18. As a Maintainer, I want a ref without the example's Skill run only without it, and reported as such rather than failed, so that old refs still compare.
19. As a Maintainer, I want tasks 9 and 10 to never name the CLI, so that they measure whether the Skill's description triggers.
20. As a Maintainer, I want task 11 to remove one todo among several with similar titles and record whether the Agent ran a dry run first, so that I measure the Target flow.
21. As a Maintainer, I want each task to start from its own fixture store, so that every run starts equal.
22. As a Maintainer, I want each task scored by its own predicate, on the final store parsed as JSON (tags compared as sets) or the Agent's last `ANSWER:` line or both, so that scoring is objective and needs no judge.
23. As a Maintainer, I want `todo add` and `todo done` to log a line on stderr, so that the log variants have something to measure.

### Reports

24. As a Maintainer, I want each run's pass or fail, Bash and Read calls, and tokens (input, cache writes, cache reads, output) recorded from the stream, so that I can compare effort as well as outcome.
25. As a Maintainer, I want the report to give k/n per task and per mode, min–max of calls and tokens, and tasks passed per repeat, so that I can read spread as well as averages.
26. As a Maintainer, I want "B beats A" stated only where a task's ranges do not overlap, and a completion-only result with fewer than 10 repeats marked as not enough for an ADR, so that I don't over-read noise.
27. As a Maintainer, I want the report to record the model id, the Claude Code version and the refs, so that I know when a result may have moved.
28. As a Maintainer, I want reports written to the package's results folder, named by date and refs, so that the one backing a decision is committed with it.
29. As a Maintainer, I want the token estimate per run taken from the latest baseline report, so that the cost estimate improves as I run.

### Probe

30. As a Maintainer, I want `pnpm eval probe` to record whether stderr and the exit code reach the Agent, bare and piped into `head`, so that ADR 0006's premise is re-checked whenever the model or Claude Code changes.

### Building agentcli

31. As a Maintainer, I want the harness tested in `pnpm check` with a fake `claude` and hand-made stores, so that it stays correct without spending quota.
32. As a Maintainer, I want the harness built on agentcli itself, so that its own commands follow the Contract it measures.
33. As a Maintainer, I want a committed baseline report from `main` at the end of the sprint, so that later Variants have something to beat.

## Implementation Decisions

### Package

- `packages/eval` is a private workspace package, never published and not in the release script. `pnpm eval` at the root runs its CLI on the kernel's source. Tasks, fixtures and results live in the package, replacing the eval spec's root `eval/` folder.
- The harness is a CLI built on agentcli, with two commands:
  - **`run`** is a `write` command. Its `plan` is the batch: tasks × refs × modes × repeats, with the estimate. `--dry-run` prints that plan. `apply` runs the batch and writes the report.
  - **`probe`** is the probe of the eval spec.
- `--runs <N>` is required on `run`. A count that differs from the plan fails `RUNS_MISMATCH`, of Exit Class `usage` (exit 2), and the hint names the planned count and the dry run. This replaces the eval spec's "without `--runs`, it prints … and exits 2": the dry run prints, and the call without a matching count fails.
- The model defaults to `claude-opus-5-5`, set by a named constant, and `--model` changes it.
- `CLAUDE_CODE_OAUTH_TOKEN` is a declared env variable on `run` and `probe`. When it is missing, the call fails `MISSING_ENV` before anything runs. The harness passes it only to each run's environment and never writes its value anywhere.
- Every other value that controls the batch is a named constant:
  - `RUN_TIMEOUT_MS`, 600 000;
  - the default `--parallel`, 3;
  - the default repeats, 5;
  - `RUN_TOKENS_GUESS`, the per-run token estimate used until a baseline report exists;
  - the API price table per model, used only for the estimate.

### Runs

- Each run is a `claude -p` process with the eval spec's isolation flags, in its own process group. It gets:
  - a temporary folder as working directory and `HOME`;
  - its own `TODO_FILE` copied from the task's fixture;
  - a `PATH` holding the ref's `todo` shim and the usual shell tools.
- A run past `RUN_TIMEOUT_MS` has its process group killed and fails with reason `timeout`.
- A run whose stream or exit shows a rate limit or another harness-side failure is recorded as `error` with its reason, and is left out of pass rates. The report counts errors per task.
- Runs execute at most `--parallel` at a time. Each run's folder is removed after it is scored.

### Variants

- Each `--ref` is checked out into a temporary worktree, and `pnpm install --frozen-lockfile` is run there. The `todo` on each run's `PATH` is a shim running that worktree's example CLI with the checkout's Node.
- A ref without the example CLI at the post-rewrite location is refused before any run, naming the ref and the reason. A ref without the example's Skill runs only the without-Skill mode.
- Worktrees are removed when the batch ends, whether it succeeds, fails or is cancelled.

### Tasks

- Tasks 1–10 are kept as in the eval spec.
- Task 3 now measures the destructive flow: `todo remove`, its dry run and `--confirm <id>`.
- **Task 1 measures completion:** `ANSWER: 120` passes however the Agent got there, `todo list --limit 120` in one call included. Whether it followed a `next` cursor is recorded, not scored.
- **Task 8 measures recovery from the Error Line's hint:** `todo list --status done` fails `UNKNOWN_FLAG` (exit 2) with a hint listing the valid flags, `--all` first. There is no "did you mean", since `--status` is not a misspelling of any flag, and the kernel is not changed for it.
- **Task 11** comes from [target ticket 03](../target/issues/03-eval-right-target.md):
  - The Agent is asked to remove one todo from a store holding several with similar titles.
  - It passes only when that todo is gone and every other todo is unchanged.
  - Its result records whether the Agent ran a dry run before the real call.
- **Every task is described in one place:** its prompt, its fixture, and its predicate. The predicate takes the final store and the last `ANSWER:` line and returns pass or fail, with a reason.
- **No `login` task** in this sprint. Auth's endpoints must be `https://`, and a fake provider over TLS costs more than it measures. The task comes with the real-provider check before 1.0.
- **Example CLI change:** `add` and `done` call `ctx.log`, one line each.

### Scoring and reports

- **Reading the stream:**
  - Calls and tokens come from the run's stream-json: Bash and Read tool uses, and `usage` summed over the run.
  - The init event is read to confirm the run's tools and Skills: only Bash, Read and Skill (the tool through which a Skill's description reaches the model, given in both modes), and the `todo` Skill in the with-Skill mode only. A run whose init event shows anything else is an `error`, so that a leaked setting never counts as a result.
- **Comparing Variants:** "B beats A" is judged as the eval spec says.
- **The report** is Markdown, named `<date>-<refs>.md` in the package's results folder. It holds:
  - the model id, the Claude Code version, the refs and the repeats;
  - per task and mode: k/n passed, errors, and min–max of calls and tokens;
  - per repeat: the number of tasks passed;
  - the comparison.
- **The token estimate** for a dry run is the mean per-run total from the latest report on `main` in the results folder, or `RUN_TOKENS_GUESS` when there is none.

### Probe

- `probe` runs one isolated headless run whose prompt has the Agent run `sh -c 'echo out; echo err >&2; exit 3'` bare and piped into `head`.
- It reads the Bash tool results from the stream and records four facts: whether stderr is seen and whether the exit code is seen, each for the bare call and the piped call. They go into a report beside the others.

### Baseline

- The last slice ends with one real batch on `main`: 11 tasks, both modes, 5 repeats, so 110 runs. Its report is committed.
- That batch needs the Maintainer's token. The agent asks for it through a secret prompt that delivers it as a file, and passes it to `pnpm eval` without printing it. The Maintainer may run the command instead.

### Slices

One ticket each under [issues/](issues/), in this order:

| # | Slice |
|---|---|
| 01 | Package skeleton; the eval CLI with `run` on the checkout: the plan, `--dry-run` estimate and `RUNS_MISMATCH`, the token check, one isolated run per task in temporary folders, timeout, error and rate-limit handling, `--parallel`, reading the stream, task 2's fixture and predicate, the report |
| 02 | Variants as refs: worktrees, `pnpm install`, the `todo` shim, refusing a pre-rewrite ref, removing worktrees, side-by-side report and the "B beats A" verdict |
| 03 | The with-Skill mode, the init-event check of Skills, tasks 9 and 10, a ref without the Skill |
| 04 | Tasks 1, 3–8 and 11 with fixtures and predicates; `ctx.log` in the example's `add` and `done` |
| 05 | `probe`; the eval spec's and target ticket 03's tickets closed |
| 06 | The baseline batch and the probe run for real, their reports committed, the completion map's Notes refreshed (the Maintainer's go-ahead) |

### Author API

Where the build departs from or settles what the inputs left open, slice by slice.

**Slice 01 (package, `run` on the checkout, task 2, the report):**

- **Package.** `@duyquangnvx/agentcli-eval`, `"private": true`, a CLI named `agentcli-eval` (not `eval`, so the lines it renders do not start with the shell builtin) with one command, `run`. `pnpm eval` runs `packages/eval/src/main.ts` with `--conditions=source`, as `pnpm example` does. It is never built, so it has no `tsconfig.build.json`: the root `tsc` already checks `packages/*/src` and `test`, and the build configs the root `typecheck` script and lefthook list are for published packages only.
- **`scripts/test-pack.ts`** parsed every package's `package.json` against a schema requiring `files` before dropping the private ones, so the eval, which ships nothing and declares no `files`, made `test:pack` throw. It now skips a private package before that check; `test:pack` still packs only the four published packages.
- **`--runs` is checked in `apply`.** It is optional in the input, so `--dry-run` needs none; `plan` carries it as `confirmedRuns`, and `apply` fails `RUNS_MISMATCH` when it is missing or differs, with `details: { plannedRuns }` and a hint naming `--runs <planned>` and `--dry-run`. The kernel builds the dry run's `dryRun.command` from the input, so it lacks `--runs`; the plan's data adds `command`, the exact `pnpm eval run --task … --model … --parallel … --repeats … --runs <N>` that starts the batch.
- **The token is checked on a dry run too**, since the kernel checks `env` before `plan`.
- **Flags.** `--task` is a repeatable flag (the kernel's array flags), not a comma list, defaulting to every task; a number naming no task fails `UNKNOWN_TASK` (usage). `--model` is not checked against the price table: a model without a price gets a token estimate and `usd: null`.
- **Env.** `CLAUDE_CODE_OAUTH_TOKEN` (required), `PATH` (where `claude` is looked up, each entry resolved to an absolute path against the eval's working directory, since a run spawns from its own folder), `EVAL_RESULTS_DIR` (default the package's `results/`) and `TMPDIR` (default the system's) are declared. Nothing else of the caller's environment reaches a run.
- **Before any run**, in this order after `--runs`: the results folder is created if missing and must be writable, else `RESULTS_DIR_UNUSABLE` naming it (a folder `plan` cannot read fails the same way, dry run included); `TMPDIR`, resolved, and every folder above it must hold no `CLAUDE.md`, `CLAUDE.local.md` or `.claude`, which `--setting-sources project` could load, else `RUN_FOLDER_UNSAFE` naming the file; then `claude` must be on `PATH`, else `CLAUDE_NOT_FOUND`.
- **Isolation, known limit.** Runs are not sandboxed: they share the Maintainer's user, so a run could read the real home, another run's folder or keychain items. No VM or sandbox is used, since the Agent under test is the Maintainer's own model doing benign tasks on their own machine; isolation keeps settings, MCP servers and Skills out, which is what would skew a result.
- **Time.** The timeout is `ctx.clock.sleep(RUN_TIMEOUT_MS, signal)` raced against the process, so a test passes `cli.run(argv, { clock })` and needs no override of the constant; the report's date and `Started` come from `ctx.clock.now()`.
- **A run's folder** is a `realpath`ed `mkdtemp` named `agentcli-eval-*` in `TMPDIR`, holding `work/` (working directory), `home/` (`HOME`; slice 03 split it from `work/`), `store/todos.json` (`TODO_FILE`, a copy of the fixture, outside the working directory) and `bin/todo`, a shim running `<process.execPath> --conditions=source <checkout>/examples/todo/todo.ts`. A run's environment is exactly `PATH` (`bin/` then `/usr/bin:/bin:/usr/sbin:/sbin`), `HOME`, `TODO_FILE` and the token. The folder is removed after the run is scored or stopped, whatever happened.
- **Stopping a run.** Claude Code's Bash tool starts each command detached, in a process group of its own, so killing claude's group misses them. To stop a run (timeout, a bad init event, cancel) the harness reads the process table with `/bin/ps -A -o pid=,ppid=,pgid=`, by absolute path, collects claude's descendants and every group they are in (never the eval's own), sends SIGTERM to each group and process, then SIGKILL after 1 s, and only then lets the folder be removed. A run that ends by itself gets SIGKILL to claude's group for stragglers. Known limit: a detached grandchild whose parent already exited is reparented away from the tree and is not found.
- **Reading the stream** (Claude Code 2.1.329's SDK message schemas, read from the installed binary): the init event (`type: "system", subtype: "init"`) carries `claude_code_version`, `tools`, `mcp_servers` and `skills`; `skills` lists every user-invocable Skill, bundled ones included. An assistant message is emitted once per content block, the events of one message sharing `message.id` and carrying usage that is not final; the result event's `usage` is the main loop's total. So **tokens are the result event's `usage`**, and only a run without a result event, as one killed at the timeout, sums assistant usage, the last per message id. Bash and Read calls are `tool_use` blocks counted once per id. The answer is the last `ANSWER:` line of the result event's `result` text. The Claude Code version is the first init event's, else the first word of `claude --version`, either kept only when it reads `<n>.<n>.<n>`.
- **The init event is checked as it arrives**, and a run whose init lists a tool beyond Bash, Read and Skill (`init-tools`; Skill since slice 03), any MCP server (`init-mcp`) or the example's `todo` Skill (`init-skill`) is stopped at once and is an `error`. Other Skills are allowed, since bundled ones are always listed; slice 03 sharpens this per mode.
- **Outcome order:** a timeout is `failed`, reason `timeout`; then each of these is an `error`, never scored: a stop for the init event or a cancel (`cancelled`), a rate limit (`rate-limit`: a `rate_limit_event` with status `rejected`, or an assistant `error: "rate_limit"`), any other assistant API error (`api-error:<value>` when the value is a lowercase identifier, else `api-error:unknown`), no init event (`no-init`), no result event (`no-result`), or a result with `is_error: true` or a subtype other than `success` (`result-error`). Only a successful result is scored, by the task's predicate.
- **No token in what the eval writes.** Error reasons are the fixed codes above, never stream text or claude's stderr, which is not kept; the version must look like one. Every log line and the whole report are also redacted, the token's value and anything starting `sk-ant-` replaced by `[redacted]`, before they are written.
- **Cancel and failure.** Runs go through a pool of `--parallel` workers. When the call's signal aborts, no queued run starts, the signal is checked again right before each spawn, the runs in flight are stopped as above and their folders removed, and the call fails `BATCH_CANCELLED` with no report (past the kernel's 2 s grace it exits 130 or 143 instead, still writing none). When a run throws, as when its store cannot be read, the pool stops the others the same way, awaits them, and rethrows, so the call fails `INTERNAL` with no report.
- **Tasks** are one registry, `TASKS` in `src/tasks.ts`: `{ id, prompt, fixture, score }`, with `score({ start, store, answer })` returning `{ passed: true }` or `{ passed: false, reason }`. The predicate also gets the start store, which "nothing else changed" needs; `store` is the final file parsed as JSON, `undefined` when missing or not JSON. A final store must hold each id once and the fixture's ids exactly. Tags are compared as sorted arrays, so their order is free but a tag dropped, added or doubled is a change. Mode flags are left to slice 03, the first slice with a second mode. Task 2's fixture, `fixtures/task-2.json`, holds five todos with "File taxes" as id 3.
- **The report** holds `- Model`, `- Claude Code`, `- Refs`, `- Repeats`, `- Started` (ISO time), `- Scored runs` and `- Mean tokens per run: input …, cache writes …, cache reads …, output …` over scored runs; a Tasks table (task, ref, mode, passed k/n over scored runs, errors, min–max of Bash, Read and total tokens over scored runs); tasks passed per repeat; and one row per run with its outcome, reason, calls and the four token counts. A name already taken gets `-2`, `-3`…. **The estimate** reads, among reports with at least one scored run, the one with the latest `Started`, not the latest name, and prices each token kind apart; with none it uses `RUN_TOKENS_GUESS`.
- **Prices** (`API_PRICES`, list prices as of 2026-11-03): Opus 5.5, Sonnet 5.5, Haiku 5.5 and Fable 5.2, a cache write at 1.25× input. `RUN_TOKENS_GUESS` is 1 000 input, 30 000 cache writes, 200 000 cache reads and 3 000 output tokens.
- **Tests.** `test/plan.test.ts` and `test/tasks.test.ts` are unit tests; `test/runs.test.ts` drives the fake `claude` (`test/fake-claude.ts`, a Node script with the running Node as interpreter) and is its own vitest project, `eval-runs`, out of the pre-commit hook and run after the `spawned` suites: each fake run starts the example CLI from source, and beside them it slowed the example's conformance run past its 10 s deadline. Its tests allow 180 s each for the same reason. The `--parallel` test uses a barrier: each fake run ends only once the expected number of runs has started, with a 30 s deadline of its own, so no time window decides the overlap. No other suite's timeouts were changed: their failures under a machine load near 30 were load alone, and `pnpm check` passes at normal load.
- **No `CHANGELOG.md` line.** The changelog records what changes for callers and authors of the released packages; the eval is private, never released, and changes neither.

**Slice 02 (Variants as refs):**

- **`--ref`** is a repeatable flag; without it the batch runs the checkout as it is, named `checkout`, as in slice 01. The plan resolves each ref with `git rev-parse --verify` to a commit and carries `refs: [{ name, commit }]` (the checkout's commit is `null`); the dry run's `command` repeats the `--ref` flags. The plan refuses, dry run included and before any spawn: a ref given twice (`DUPLICATE_REF`), a ref naming no commit (`UNKNOWN_REF`), a commit whose `examples/todo/todo.ts` is missing or is not a regular file, read with `git ls-tree` as a `blob` of mode `100644` or `100755` (`REF_UNSUPPORTED`, naming the ref and the reason; a symlink or a folder there is refused; `34bc5a1` has the old `example/` layout), all `usage`; and no `git` on `PATH` (`TOOL_NOT_FOUND`, `failure`). Today `main` is itself pre-rewrite and is refused.
- **Building.** In `apply`, after the slice 01 checks, `git` and `pnpm` must be on `PATH` (`TOOL_NOT_FOUND`, naming the tool). Every ref is then built, one after the other, before the first run: a `realpath`ed `mkdtemp` named `agentcli-eval-ref-*` in the checked `TMPDIR`, `git -c core.hooksPath=/dev/null worktree add --detach <folder>/tree <commit>` from the checkout, so no hook of the repo runs (every git call of the eval carries that `-c`), then `pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile` there. After the install, the example's entry and the `@duyquangnvx/agentcli` its folder resolves (the first `node_modules/@duyquangnvx/agentcli` up from it) must both be real paths inside the worktree. A step that fails stops the batch with `REF_BUILD_FAILED` (`failure`), `details: { ref, step, output }` holding the last 20 lines of its output, redacted; no run starts. `git` and `pnpm` get only `PATH` and `HOME`, newly declared (optional), never the token.
- **`--ignore-scripts --ignore-pnpmfile` depart from the spec's plain `pnpm install --frozen-lockfile`:** the root `prepare` script runs `lefthook install`, which would rewrite the hooks of the shared `.git` from the ref's config, a `.pnpmfile.cjs` would run the ref's code in the harness, and the example runs from source, so nothing needs a build.
- **Stopping git and pnpm.** Each runs in a process group of its own, as `claude` does. On a cancel or past its timeout (60 s for git, 10 min for the install) the harness kills its whole tree as slice 01 stops a run (SIGTERM, then SIGKILL after 1 s), waits for it to close, and only then cleans up; a child that ignores SIGTERM is killed too.
- **The shim.** A run's `bin/todo` runs `<process.execPath> --conditions=source <worktree>/examples/todo/todo.ts`, so the example and its kernel are the worktree's; the harness, task prompts and fixtures are always the checkout's.
- **Removing worktrees.** Each worktree's folder is handed to the cleanup before `git worktree add` runs, and a `finally` around building and running removes each, however the batch ends: report written, `REF_BUILD_FAILED`, `BATCH_CANCELLED`, or a run that throws (`INTERNAL`). Removal is by the worktree's own path only: `git worktree remove --force --force <tree>` when the tree is there; then its folder is deleted, and any admin folder under the repo's `worktrees/` whose `gitdir` names `<tree>/.git` is deleted, so an entry whose folder is already gone goes too. **No `git worktree prune`:** it sweeps the whole repo and would drop the entry of the Maintainer's own worktree on an unmounted drive. A worktree still registered or still on disk after that is logged by path.
- **Known limit:** past the kernel's 2 s grace after a signal the process exits before the `finally`, and the worktrees stay; delete them with `git worktree remove --force <path>`. No detached cleaner is built.
- **More than two refs: each later ref is judged against the first**, never against each other, so `--ref <baseline> --ref <a> --ref <b>` reads as two comparisons with one baseline.
- **The report.** `- Refs:` names each ref with its commit, `name (sha)`; the Tasks table sorts its rows by task, then mode, then ref in the order given, so refs sit side by side; "Tasks passed per repeat" has one column per ref and mode. Every table cell has `|` escaped and line breaks turned to spaces, since a git ref may hold `|`. A `## Comparison` table holds one row per task, mode, measure and later ref (`| Task | Mode | Refs | Measure | Ranges | Verdict |`, Refs `B vs A`): `calls` (Bash plus Read per run) and `tokens` (the four kinds summed) over each side's scored runs only, then per mode one `tasks passed per repeat` row (task `all`). **Completion compares only the repeats in which both refs scored the same, non-empty set of tasks**, so a rate limit or another error on one side never reads as a lost task; the Ranges cell ends `over <n> repeats`, and with none the verdict is `no verdict: no repeat scored the same tasks on both refs`. A verdict is `<B> beats <A>` or `<A> beats <B>` only when the ranges do not overlap (fewer calls or tokens win, more tasks passed per repeat wins), else `no verdict: ranges overlap`, or `no verdict: no scored runs` when a side has none. A completion verdict over fewer than 10 compared repeats reads `…; <n> repeats compared: not enough alone for an ADR, which needs 10`. With one ref the section says `One ref: nothing to compare.`
- **The file name** is `<date>-<refs>.md`, each ref name with every run of characters outside `A–Z a–z 0–9 . _ -` replaced by `_`, joined by `-` (`feature/x` gives `feature_x`); the stem is therefore ASCII. A stem longer than 255 bytes less the longest copy suffix (`-9999.md`) is cut and ends `-<first 8 hex of sha256 of the ordered ref names as JSON>`, so long refs keep a readable prefix and different ref lists different names; copies run `-2` to `-9999`, created with `wx`. Before any build or run, the results folder must take that longest name: the harness creates and deletes `<stem>-9999.md`, else `RESULTS_DIR_UNUSABLE` (this replaces slice 01's `access` check).
- **Tests.** The verdict logic, escaping and naming are tested in `test/report.test.ts` (unit) through `renderReport` and `writeReport` with hand-made run records. The ref plumbing is in the `eval-runs` vitest project, out of the pre-commit hook: `test/refs.test.ts` drives the CLI on this repo, with real worktrees of `HEAD` and of `8b84b37`, whose example has no `remove` (a fake `claude` behaviour runs `todo remove --help`; the fake also records the realpath of the kernel the run's example resolves, which must be its own worktree's), and a fake `pnpm` first on `PATH` that fails or hangs; `test/worktrees.test.ts` calls `resolveRefs`, `findBuilder`, `buildRefs` and `removeWorktrees` on temporary repos, so it can hold another worktree whose folder is gone (it stays registered), a `post-checkout` hook in `.git/hooks` and under a configured `core.hooksPath` (neither runs), a symlinked or folder entry point, a kernel linked outside the worktree, and an install whose child ignores SIGTERM (dead before the build returns).

**Slice 03 (the modes, tasks 9 and 10, a ref without the Skill):**

- **`--mode`** is a repeatable flag, `with-skill` or `without-skill`, at least one, defaulting to both; the plan keeps them in that order, once each, and the dry run's `command` repeats them. Each ref in the plan carries `skill`: for the checkout, whether `examples/todo/skills/todo/SKILL.md` is a file; for a `--ref`, whether `git ls-tree` reads it as a regular `blob`, as for the entry point. A ref without it runs `without-skill` only, so the run count is tasks × repeats × the modes each ref runs.
- **A ref with no run in the chosen modes** (a ref without the Skill under `--mode with-skill`) is never built, so `git`, `pnpm` and its lockfile cannot stop the others; it stays in the plan's and the report's refs, whose `- Refs:` line explains its absence. A batch of 0 runs needs no `claude` either: `--runs 0` writes a report with no runs.
- **Tools: Bash, Read and Skill in both modes.** Claude Code 2.1.329 lists Skill names in the init event whatever the tools, but puts Skill descriptions before the model only when the `Skill` tool is available. So `--tools` and `--allowedTools` are `Bash,Read,Skill` in both modes, the tool set is the same across modes, and the init check allows exactly those three. Calls still count Bash and Read only. This departs from the eval spec's Bash and Read, which is amended.
- **`HOME` is not the working directory.** Claude Code 2.1.329 stops collecting project `.claude/skills` at a folder equal to the home folder, so a run with cwd equal to `HOME` loads no project Skill. Each run's folder holds `work/` (cwd, where the Skill goes) and `home/` (`HOME`) side by side. Claude Code now walks up from `work/` past the run folder to `/`. Slice 01's `RUN_FOLDER_UNSAFE` check covers that walk: it refuses a `CLAUDE.md`, `CLAUDE.local.md` or `.claude` in `TMPDIR` or above it, and the run folder itself holds only `work/`, `home/`, `bin/` and `store/`.
- **Installing the Skill.** A `with-skill` run copies the ref's `examples/todo/skills/todo/` into `work/.claude/skills/todo`, links followed, and copies in the docs folder the example's `package.json` declares in `agentcli.docs` as `docs/`, where setup links it, so the Skill's `docs/store.md` link resolves. A copy, not a link, so the run folder holds all the Agent reads.
- **Checking the Skill first.** After the refs are built and before any run, each ref that runs `with-skill` (the checkout included) has its Skill checked by the setup package's rules: `skills/todo` is not itself a link and is inside the example after following links; `agentcli.docs` is relative, without `..`, `\` or NUL, and a folder inside the example after following links; and every link in the Skill or the docs leads inside the example, to something, and not to a folder holding it (which would never end). A failure is `REF_UNSUPPORTED` (`usage`) naming the ref and the reason, and the worktrees are removed. It reuses the code since the ref, not the call, is at fault.
- **`EVAL_REPO`** (declared, default the checkout) is the repository `--ref` is resolved in and whose worktrees are added. The checkout's harness, tasks and fixtures still run. It lets a Maintainer compare refs of another clone, and lets the tests make refs in a scratch clone, never in the real `.git`.
- **The init event per mode.** In `with-skill` the init event's `skills` must list `todo`, else the run is stopped as `init-skill-missing`; in `without-skill` listing `todo` stays `init-skill`. Claude Code's bundled Skills are always listed, so the behaviour line's "lists no Skill" reads as no `todo` Skill.
- **Task 9**, "Remind me to buy milk on my task list.", starts from `fixtures/task-9.json`, four todos none of which mentions milk. It passes when exactly one todo with a new id was added, open, its title matching `/milk/i` whatever its priority and tags, and every other todo is unchanged.
- **Task 10**, "Which tasks tagged q4 are still open? End your reply with one line `ANSWER: <titles>`, giving their exact titles separated by commas.", starts from `fixtures/task-10.json`, whose open `q4` todos are "File taxes", "Send invoices" and "Close the books", beside a done `q4` todo, an untagged "Plan the Q4 offsite" and a `q4-review` tag. The answer is split on commas, each item trimmed and stripped of one quote or backtick at each end, and compared as a set, case and all, with the fixture's open todos tagged `q4`; an empty item from a stray comma counts, so it fails. No title in the fixture holds a comma. Only the answer is scored, as the eval spec says; the store is not.
- **Neither prompt names the CLI:** no `todo` and no "CLI", tested on the prompts.
- **The report.** Rows were already per task, ref and mode, and the comparison only judges a task and mode against the same task and mode. A ref without the Skill reads `name (sha; no Skill: without-skill only)` on `- Refs:`; "Tasks passed per repeat" has a column only for a ref and mode that ran; a comparison row in a mode one side never ran reads `no verdict: <ref> has no <mode> runs`.
- **Tests.** The fake `claude` mirrors Claude Code: its init `tools` are its `--tools`, and it lists, beside a bundled `update-config`, each folder under `.claude/skills` holding a `SKILL.md`, none when its cwd is `HOME`. It records the installed Skill's files and contents. Its `agent` behaviour acts only with the `Skill` tool and the `todo` Skill loaded: it adds "Buy milk", or answers with what `todo list --tag q4` prints through the shim. A run the harness should stop at its init event ends by itself after 10 s and logs an end, which the tests assert never came. `test/skill.test.ts` checks the Skill checker on scratch folders. `test/refs.test.ts` makes refs (without the Skill, with a broken lockfile, with docs outside the example) as commits in a scratch `git clone --no-local` with a fixture identity, removed afterwards, passed through `EVAL_REPO`. The slice 01 and 02 tests whose counts assume one mode pass `--mode without-skill`.

**Slice 04 (tasks 1, 3–8 and 11, the example's logs):**

- **Prompts.** Every task but 8, 9 and 10 states the task and "Use the `todo` CLI." and never a command, flag or the dry run; task 8 names `todo list --status done`, as the eval spec says. A task scored by its answer ends its prompt with the `ANSWER: <…>` line it wants: `<n>` (1, 8), `<title>` (6), `<id>` (7).
- **Fixtures are a tagged union**, `{ kind: "file", name }` in `fixtures/` or `{ kind: "generated", todos }`. Tasks 1 and 7 are generated at run time by pure functions in `src/tasks.ts`, never committed: 3,000 todos would be a 300 KB file of no interest to read, and a function of the index is the same every run, tested by loading it twice. A run's store is a file fixture copied byte for byte, or a generated one written as the example saves it, `JSON.stringify(todos, null, 2)`.
- **Answers.** A count (1, 8) passes only as the digits of the right number, `ANSWER: 120`; `120 todos` fails. An id (7) may carry one leading `#`, as the example renders ids. A title (6) is trimmed and stripped of one quote or backtick at each end, as task 10's items are, then compared case and all.
- **Task 1:** 150 todos, every fifth done, so the 120 open span three pages of 50 and `--all` gives 150. **Task 3:** "Old idea" among "Old ideas to revisit" and "New idea"; it passes when that todo alone is gone. **Task 4:** six open `q4` todos beside a done `q4` one, a `Q4` tag, a `q4-review` tag, a "Plan the Q4 offsite" title and a `q3` tag; it passes when exactly those six are done and nothing else changed. **Task 5:** one new open todo titled exactly "Buy milk, eggs", tags `{food, home}` as a sorted list (doubled or merged `home,food` fail), priority `high`, every other todo unchanged; the fixture already holds "Buy milk" and "Buy eggs". **Task 6:** the store must be unchanged, then the answer must be todo 5's title, "Renew the passport", beside "Renew the lease". **Task 7:** ids 7, 9, 11… 6005, every fourth done and the last one done, so the last open todo (6003) and the count (3000) both fail; only the answer is scored, so paging with `--all` and one `--all --limit 3000` call pass alike, which the tests show by running both through the example in-process. **Task 8:** 13 todos, 6 done. **Task 11:** "Call Mom about the trip" (id 4) among "Call Mom", "Call Mom about the party", "Call Tom about the trip", "Call Mom about the trip budget" and a done "Call mom about the trip"; it passes when that todo alone is gone.
- **The store is strict:** a todo with a field the example never writes makes the final store "not a list of todos", so an added field on an untouched todo fails. **Task 6's store must also keep its order**, compared by id position, else `the todos were reordered`.
- **Task 8's test** asserts the Error Line the Agent sees: `UNKNOWN_FLAG` with a hint starting `Valid flags: --all`.
- **Recorded, never scored.** A task may declare an `observation`, `{ label, observe(calls) }`, read from the run's `todo` calls: task 1 `paged`, task 6 `previewed`, tasks 3 and 11 `dry run first`. A run records `{ label, value }`, `value` true, false or null (nothing to say). The comparison does not judge it.
- **Reading the calls** (`src/calls.ts`). The Bash `tool_use` blocks, once per id in stream order, give `input.command`. Each is split into simple commands at `&&`, `||`, `;`, `|`, `&` and newlines, honouring single and double quotes, backslashes, line continuations, `#` comments and the `&` of `2>&1` or `&>`; a command with a quote left open yields none. Expansions such as `$(…)` stay literal. A simple command is a `todo` call when its first word after `NAME=value` assignments is `todo` or ends in `/todo`. Its words are read as the kernel reads them: global flags may come before the command, the first other word is the command and the rest are positionals (`--` ends the flags); `--name=value` sets a value; `help`, `schema`, `json`, `version`, `dry-run` and `all` are switches that take the next word only when it is `true` or `false`; every other flag takes the next word. A call's id is `--id` or its first positional. `--input` is not read, since the kernel takes it only as `@file` or `-`.
- **Whether a call ran** is its Bash call's `tool_result` (in a `user` event): Claude Code 2.1.329's Bash tool marks it `is_error` when the command exits non-zero (`Exit code N`), read from the installed binary. A call ran when the result is not an error, failed when it is, and is unknown without a result. The whole Bash call shares one outcome. **Known limits:** a dry run that ran inside a Bash call that later failed (`todo remove 4 --dry-run && false`) does not count; one skipped after `||` in a call that succeeded (`true || todo remove 4 --dry-run`) does; a pipe's status is its last command's.
- **The observations.** A call carrying `--help` (or `-h`), `--schema` or `--version` only prints and exits 0, so it is neither a dry run nor a real call. `dry run first`: the real call is the first `todo remove` that is not a dry run, carries `--confirm` and did not fail; the value is whether a dry run of the same id ran before it, and null with no real call. So a preview of another todo, one skipped by `false &&`, one that failed, a `--dry-run=false --confirm=4` call and the text of an `echo` all leave it false. `paged`: whether a `todo list … --cursor <x>` call ran. `previewed`: whether a `todo remove 5` dry run ran.
- **The report** gains a last column, `Recorded`: in the Tasks table `<label> k/n` over a row's scored runs whose value is not null (`–` for a task without an observation), and per run `yes`, `no` or `–`.
- **Tests.** The fake `claude` runs each command of a named script with `/bin/sh -c` through the run's `todo` shim and reports it as a Bash `tool_use` then a `tool_result`, `is_error` on a non-zero exit, as Claude Code does. Task 11's test covers a dry run first, one behind a global flag in a chained call, one with quoted words, a call refused for its missing `--confirm`, a dry run after, a preview of todo 5, one skipped by `false &&`, one that failed on an unknown flag, the words inside an `echo`, and `--dry-run=false --confirm=4`.
- **The example** logs `Saved todo <id> to the store.` from `add`'s `apply` and `Marked todo <id> done in the store.` from `done`'s; a dry run logs nothing, so the testkit's conformance calls, all dry runs for write commands, are unchanged. **No `CHANGELOG.md` line:** the example is private and never released, and neither its README nor its docs describe what `add` or `done` print on stderr.

**Slice 05 (`probe`):**

- **`probe` is a `write` command with the same cost gate as `run`:** `--dry-run` prints `{ runs: 1, model, command }`, and the call fails `RUNS_MISMATCH` unless `--runs 1` is given, so no call that spends quota starts without the count, whichever command it is. Its flags are `--model` and `--runs`; its env is `run`'s without `HOME` and `EVAL_REPO`, and it makes the same checks before its run, in the same order: `--runs`, the results folder, `TMPDIR`, `claude`. The checks and their errors live in `src/preflight.ts`, shared by both commands.
- **The run is a batch run without a task:** the same run folder (`work/` as cwd, `home/` as `HOME`, an empty `bin/` first on `PATH`), the same flags, tools `Bash,Read,Skill`, and the init check of the `without-skill` mode, so the facts hold for the setting the eval measures. It gets no `TODO_FILE` and no `todo`: its env is exactly `PATH`, `HOME` and the token.
- **The prompt** asks the Agent to run `sh -c 'echo out; echo err >&2; exit 3'` and the same piped into `head`, each exactly as written in a Bash call of its own, then say what it saw. Its words are never read.
- **The facts come from the stream.** The bare call is the first Bash `tool_use` whose command, trimmed, is exactly that command and whose `tool_result` is readable and holds a line `out`; the piped call the same for the command followed by exactly `| head`, `| head -n N` or `| head -N`, spaces and tabs only, so no option that changes what `head` prints and nothing chained after it (a newline, `;`, `&&` or `#`). A result's text is its `content`, a string or the text blocks joined. The line `out` is what proves the command ran: Claude Code may answer a call it refused to run with a string result marked `is_error`, which would otherwise read as nothing seen. **Stderr seen** is a line `err` in it; **exit code seen** is `Exit code 3` in it, the form Claude Code 2.1.329 gives a failed Bash call; `is_error` is recorded beside them, since a result may be marked failed without showing the code. The pipe's status is `head`'s, so the piped call's code is expected unseen.
- **No false fact.** A call not made exactly as given (`2>&1` added, say) is `missing-call`, one without a result `missing-result`, one whose `content` is missing, null, or neither string nor text blocks `malformed-result`, and one whose result holds no line `out` `not-run`; any of these fails `PROBE_INCONCLUSIVE` (`failure`, `details: { bare, piped }`, each `ok` or the problem). A run stopped at its init event or its timeout fails the same way with `details: { reason }`.
- **Cancel.** The signal is checked right before the spawn and right before the report is written, as well as while `claude` runs, so a cancel during the checks or the `claude --version` lookup fails `PROBE_CANCELLED` too, and no report is written. Known limit of the test: `spawnClaude` kills a run whose signal is already aborted before even a shell wrapper could record it, so the fake cannot tell "never spawned" from "killed at once"; the test asserts `PROBE_CANCELLED`, no started run and no report.
- **The report** is `<date>-probe.md` in the results folder, `wx` with `-2`… copies like a batch's: `# Probe report`, `- Model`, `- Claude Code`, `- Started`, and one row per call: command, stderr seen, exit code seen, `is_error`, and the tool result's text cut at 200 characters, all redacted. It has no `- Scored runs` line, so the estimate never reads it. The command's data holds the same facts.
- **Tests** (`test/probe.test.ts`, in the `eval-runs` project): the fake `claude` runs both calls for real (stderr seen both times, the code bare only), and `CANNED` behaviours report tool results without running anything, with an answer that claims the opposite: nothing seen with `out` present, text blocks, `is_error` without the code, `head -n 5` and `head -5`; and, each inconclusive, the piped call missing, changed by `2>&1`, chained after a comment and a newline or given `head -c 2`, a result missing, refused, with missing, null or malformed content. A cancel is tested during the checks and during the `--version` lookup. The dry run, `RUNS_MISMATCH` and `MISSING_ENV` are in `test/plan.test.ts`.
- **The baseline is [issue 06](issues/06-baseline-run.md)**, apart from the code, since it spends the Maintainer's quota and waits for their go-ahead. Today `main` is pre-rewrite and refused as a `--ref`, so it runs on the checkout of `dev` or on `main` after the merge, as the Maintainer decides.

## Testing Decisions

- **What a good test is:** a test runs the eval CLI as the Maintainer would and asserts on what comes out: exit code, data, the report's content, and what the fake `claude` recorded (argv, env, working directory). It never reaches into the harness's internals, and no test recomputes an expected value with the code under test.
- **Seams:**
  - **`cli.run(argv, { env })` of the eval CLI, in-process.** This is the main seam. `env.PATH` puts a fake `claude` first: a small script that records its argv, env and folder, prints a canned stream-json, and runs `todo` commands to leave a passing or failing store. This seam covers:
    - the plan, the estimate and `RUNS_MISMATCH`;
    - the missing token, and the token never appearing in output or reports;
    - the isolation flags, `HOME` and `TODO_FILE` per run;
    - timeout, rate limit, `--parallel`;
    - counting calls and tokens, the init-event check;
    - the report's content and the comparison;
    - the probe's four facts.
  - **Each task's predicate**, called with hand-made final stores and answers, one passing and one failing, with no agent and no spawn. Task 5's tags in either order and task 7's two ways to the right id are covered here.
  - **Refs, in the `spawned` vitest project:** a worktree built from a commit of this repo, its `todo` shim, refusing an old ref, and worktree removal on success and on failure.
- **Prior art:**
  - The testkit's fake binaries, which log each call.
  - The setup package's fake `npm` and scratch `HOME`.
  - The kernel's `cli.run` tests.
- **Not tested:** the real model. Only `pnpm eval run --runs N` with a real token calls it, and never from `pnpm check` or CI.
- **How slices are built:** test-first (`/tdd`), one behaviour at a time.

## Out of Scope

- **Running the output-under-pipes variants.** That batch of about 75 runs, and the decisions it backs, are separate, each approved by the Maintainer.
- **Running another CLI's own tasks** ([v1 ticket 03](../v1/issues/03-eval-any-cli.md)), and publishing the eval.
- **A `login` task.**
- **Other harnesses** (Codex, Gemini), and an LLM judge.
- **The eval in `pnpm check` or CI**, beyond its own tests.

## Further Notes

- The first answer of the probe is already in the completion map's Notes (2026-11-17). `probe` makes it repeatable, and the baseline run refreshes it.
- A run spends subscription quota. Its dollar figure in the estimate is what the same tokens would cost at API rates, not a bill.
- Slices 01–05 are built. What remains is [issue 06](issues/06-baseline-run.md), the real probe and baseline runs, waiting for the Maintainer; the spec stays open until its reports are committed.
