# agentcli eval

Runs Claude Code headless on fixed tasks against the example `todo` CLI and writes a report: tasks passed, calls and tokens, and a "B beats A" verdict between refs. Private, never published. Why it is built this way: [the eval package spec](../../.scratch/eval-package/spec.md).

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
- `--mode with-skill|without-skill`: repeat for both (default both). With the Skill, the example's Skill is installed as a project Skill.
- `--ref <git ref>`: build that ref in a temporary worktree and run it; repeat to compare, each against the first (default the checkout as it is). A ref from before the kernel rewrite is refused.
- `--repeats`, `--parallel`, `--model`: see `pnpm eval run --help`.

## Probe

```sh
CLAUDE_CODE_OAUTH_TOKEN=placeholder pnpm eval probe --dry-run
pnpm eval probe --runs 1
```

One run that has the agent call `sh -c 'echo out; echo err >&2; exit 3'` bare and piped into `head`, recording from the stream whether stderr and the exit code reached it. Run it again when the model or Claude Code changes.

## Reports

Markdown files in `results/` (or `EVAL_RESULTS_DIR`): `<date>-<refs>.md` for a batch, `<date>-probe.md` for the probe, never overwritten. Commit the one that backs a decision. A dry run's estimate reads the latest batch report.
