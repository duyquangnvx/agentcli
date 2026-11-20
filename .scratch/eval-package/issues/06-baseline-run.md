# 06: The baseline batch

Status: resolved

**What to build:** nothing new; run the eval for real once and commit what it writes.

1. The probe: one run.
2. The baseline batch: 11 tasks × 2 modes × 5 repeats = 110 runs.
3. Commit both reports from `packages/eval/results/`, and refresh the probe's facts in the completion map's Notes (dated, with the Claude Code version and model the report names).

Both spend the Maintainer's subscription quota, so the Maintainer gives the go-ahead and decides where the baseline runs:

- **On the checkout of `dev`, without `--ref`** (labelled `checkout` in the report, its commit noted in the commit message). `main` cannot be a `--ref` yet: until `dev` is merged it has the pre-rewrite `example/` layout, which the eval refuses as `REF_UNSUPPORTED`.
- **Or on `main` after `dev` is merged**, still without `--ref` from a checkout of `main`, or with `--ref main` from any post-rewrite checkout.

The token comes from `claude setup-token` and goes in `CLAUDE_CODE_OAUTH_TOKEN`, never on the command line or in a file in the repo. An agent asks for it through a secret prompt delivered as a file and passes it as `CLAUDE_CODE_OAUTH_TOKEN="$(cat <file>)"` without printing it; or the Maintainer runs the commands.

```sh
CLAUDE_CODE_OAUTH_TOKEN=placeholder pnpm eval probe --dry-run   # runs: 1
CLAUDE_CODE_OAUTH_TOKEN="$(cat <token file>)" pnpm eval probe --runs 1
CLAUDE_CODE_OAUTH_TOKEN=placeholder pnpm eval run --dry-run     # runs: 110, and the estimate
CLAUDE_CODE_OAUTH_TOKEN="$(cat <token file>)" pnpm eval run --runs 110
```

A dry run needs the variable set, since the kernel checks `env` before the plan, but never reads its value, so a placeholder does.

See `../spec.md` (Baseline, Probe) and `packages/eval/README.md`.

**Blocked by:** 05, and the Maintainer's go-ahead

- [x] The probe's report committed, and its facts in the completion map's Notes
- [x] A baseline batch, 11 tasks × 2 modes × 5 repeats, run with a real token and its report committed

**Run:** 2026-11-20 on the checkout of `dev` at 01fa0f1, Claude Code 2.1.329, `claude-opus-5-5`: [probe](../../../packages/eval/results/2026-11-20-probe.md), [baseline](../../../packages/eval/results/2026-11-20-checkout.md), 105/110 passed, 0 errors. Every failure is task 9 without the Skill.
