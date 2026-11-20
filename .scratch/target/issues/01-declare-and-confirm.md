# 01: Declare a Target and confirm with `--confirm`

Status: resolved

Replaced by [the kernel spec](../../kernel/spec.md)'s slices, which built it.

**What to build:** `target` on `defineCommand`, its type and `createCli` rules, and `--confirm <value>` replacing `--yes` on `destructive` commands, with `CONFIRMATION_REQUIRED` and `CONFIRMATION_MISMATCH` in the gate order of the spec. Help examples of a destructive command render the `--dry-run` form and the `--confirm` line explains the flag; `render` never adds it. A `write` or `destructive` command without `output` becomes a `createCli` issue; the example's `add`, `done` and `remove` already declare one. The example's `remove` declares `target: "id"`. The testkit's `destructive-guard` takes the confirmed call only from the `dryRun` line and never runs it ([testkit](../../testkit/spec.md)). `--yes` goes everywhere it lives: `README.md`, `docs/how-to/add-a-command.md`, `docs/how-to/test-a-cli.md` (its `clear` gains a scope Target), the `CONFIRMATION_REQUIRED` description, doc comments and hints in `src/`, the synonym table, `test/`, and `.agents/skills/agent-friendly-cli`. See `../spec.md`.

**Blocked by:** the testkit sprint (`../../testkit/issues/04-list-and-destructive-checks.md`)

- [ ] `todo remove 3 --confirm 3` and `todo remove 3 --confirm 03` delete; `todo remove 3` fails `CONFIRMATION_REQUIRED` with a hint naming `--dry-run` and `--confirm <id>` but no value; `todo remove 3 --confirm 4` and `--confirm x` fail `CONFIRMATION_MISMATCH` naming both values; all exit 2
- [ ] A fixture array Target: `remove 3 4 5 --confirm 3,4,5` deletes; `--confirm 5,4,3` fails `CONFIRMATION_MISMATCH`
- [ ] `--input @file` supplying the Target still needs `--confirm`
- [ ] Missing `--confirm` fails before input is read; a mismatch fails after input and before the environment (`test/env.test.ts` updated)
- [ ] `todo remove 3 --yes` fails `UNKNOWN_FLAG` with "did you mean --confirm"; `todo add x --confirm x` fails `UNKNOWN_FLAG`
- [ ] A `destructive` command without `target`, and `target` on a `read` command, are type errors (`@ts-expect-error`) and `createCli` issues
- [ ] A Target field that does not exist, is not required, is nullable or is an object, and a `destructive` input with a `confirm` field, are `createCli` issues
- [ ] `todo remove --help` shows "Destructive: requires --confirm <id>." and the example `todo remove 3 --dry-run`, with no `--confirm` in any example; a `next` or `ctx.fail({ run })` naming a destructive command never carries `--confirm`
- [ ] `--schema` shows `target` on the command
- [ ] A fixture `write` command and a fixture `destructive` command without `output` are `createCli` issues
- [ ] A fixture destructive command whose example carries `--confirm` fails `destructive-guard` without being run; the testkit never runs the `dryRun` line's command
- [ ] `rg -- '--yes' src/ docs/how-to/ README.md .agents/skills/ example/` finds no hits outside the synonym table and its test
- [ ] A `### Changed` line starting with `**Breaking:**` in CHANGELOG
