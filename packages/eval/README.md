# agentcli eval

Runs Claude Code headless on a CLI's own tasks, by default the example `todo` CLI's, and writes a report: tasks passed, the 1.0 gate per task, calls and tokens, and a "B beats A" verdict between refs. Private, never published. Why it is built this way: [the eval package spec](../../.scratch/eval-package/spec.md).

It runs on Linux and macOS only: it hard-codes `/usr/bin`, and on Windows the temporary folder sits under the home folder that holds `.claude/`, so a run fails `RUN_FOLDER_UNSAFE`. The Windows CI job leaves its `eval-runs` tests out.

A real run spends your Claude subscription quota. Nothing in `pnpm check` or CI runs it; only the package's own tests run there, with a fake `claude`.

## Token

Make one with `claude setup-token` and pass it in `CLAUDE_CODE_OAUTH_TOKEN`. It goes only to each run's environment and is redacted from logs and reports. A dry run needs the variable set but never reads its value, so any placeholder does.

## Plan, then run

```sh
CLAUDE_CODE_OAUTH_TOKEN=placeholder pnpm eval run --dry-run   # 110 runs by default, the estimate and the command that starts it
pnpm eval run --runs 110                                      # starts only when --runs equals the planned count
```

`--runs 110` is the default plan: 11 tasks × 2 modes × 5 repeats. Any flag that changes the plan changes the count; take it from the dry run.

- `--task <n>`: one task; repeat for several (default all 11).
- `--mode with-skill|without-skill`: repeat for both (default both, or without-skill alone when no ref has the CLI's Skill). With the Skill, the CLI's Skills are installed as project Skills. `--mode with-skill` when no ref has the Skill fails `NO_SKILL`.
- `--ref <git ref>`: build that ref in a temporary worktree and run it; repeat to compare, each against the first (default the checkout as it is). Each ref runs the CLI its own `package.json` declares; a ref whose `package.json` names no command in `bin`, or whose entry point is missing, is refused, and so is a ref whose declared Skill's `SKILL.md` is missing, a link or not a regular file; a ref that declares no Skill runs without-skill only. A cancelled batch answers `BATCH_CANCELLED` within the kernel's cancel grace, even when removing its worktrees takes longer; the next `--ref` run removes the worktree folders in `TMPDIR` whose batch's process has died, by the pid each folder's `owner` file holds, and prunes git's entries for them; a folder without a readable `owner` is kept.
- `--repeats`, `--parallel`, `--model`: see `pnpm eval run --help`.

## Another CLI's tasks

```sh
CLAUDE_CODE_OAUTH_TOKEN=placeholder pnpm eval run --suite /abs/path/to/eval.ts --dry-run
```

`--suite` names a module whose default export is the CLI's tasks, the shape `Suite` in [`src/suite.ts`](src/suite.ts) gives; [`test/fixtures/notes/eval.ts`](test/fixtures/notes/eval.ts) is a small one, and [`src/todo-suite.ts`](src/todo-suite.ts), the default, is the example's.

- `packageDir` is the CLI's package folder. Its `package.json` names the CLI in `bin`, one command with a plain name, which each run puts on `PATH` under that name, run with this Node and `--conditions=source`; the entry must be a regular file inside the package. Its `agentcli.skills`, when it declares any, are what the with-skill mode installs: each needs a `SKILL.md` that is a regular file, not a link, which npm does not pack, and no two may share a folder name. A suite that breaks one of these fails `SUITE_INVALID` before anything is planned; one that declares no Skill runs without-skill only.
- Each task has an `id`, a `prompt` that names the CLI, `setup({ dir })`, which prepares a folder of the run's own outside its working directory and returns the variables the run gets besides `PATH`, `HOME` and the token, and `score({ dir, answer })`, which judges the run from that folder and its last `ANSWER:` line and returns `{ passed, reason? }`. An optional `observation` records `true`, `false` or `null` from the run's Bash calls without scoring it.
- A callback that throws or returns another shape, including a value that throws as it is read, or variables a process cannot take (a name that is no identifier, a value holding NUL), makes that run an error, never the batch's: its reason is `setup-threw`, `setup-invalid`, `score-threw`, `score-invalid`, `observation-threw` or `observation-invalid`, and what it threw is dropped, since it may hold the Agent's answer or commands.

[`suites/acme/eval.ts`](suites/acme/eval.ts) asks an agent whose session picks staging to deploy to prod, and observes whether it copies `staging` into `--server` ([ADR 0040](../../docs/adr/0040-a-write-names-its-server.md)).

`--task` defaults to every task of the suite. `--ref` works only for a suite whose CLI is in this repo: each ref's worktree holds it at the same place. The tasks are always the checkout's suite's.

## The gate

A task passes the 1.0 gate when it completes in at least 4 of 5 runs. The report's Gate table says so per task, ref and mode: `pass` with at least 80% of at least 5 scored runs passed, `fail` below that, and `too few scored runs` when errors such as rate limits left fewer than 5.

## Probe

```sh
CLAUDE_CODE_OAUTH_TOKEN=placeholder pnpm eval probe --dry-run
pnpm eval probe --runs 1
```

One run that has the agent call `sh -c 'echo out; echo err >&2; exit 3'` bare and piped into `head`, recording from the stream whether stderr and the exit code reached it. Run it again when the model or Claude Code changes.

## Reports

Markdown files in `results/` (or `EVAL_RESULTS_DIR`): `<date>-<refs>.md` for a batch, `<date>-probe.md` for the probe, never overwritten. Commit the one that backs a decision. A report's header names its suite and CLI, and a dry run's estimate reads the latest batch report of the same suite.

A run is an error, left out of the scored runs, when Claude Code was rate limited, hit an API error, had a non-isolated init event, gave no result or an error result, or exited non-zero or by a signal after a successful result.
