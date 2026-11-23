# 02: Every dry run hands back the call to run

Status: resolved

Replaced by [the kernel spec](../../kernel/spec.md)'s slices, which built it.

**What to build:** Every dry run ends stderr with `{"dryRun":{"command":…}}`: the same call without `--dry-run` and `--fields`, with no `--json` (output is JSON when piped), plus `--confirm <value>` for a `destructive` command. A TTY prints `run: <command>` after "dry run: nothing was changed". `RunResult.dryRun` and `OUTPUT_CONTRACT` follow. The testkit's `destructive-guard` checks the dry run's command against `--schema` without running it. ADR 0010 moves to `accepted`. See `../spec.md`.

**Blocked by:** 01

- [ ] `todo remove 3 --dry-run` ends stderr with `{"dryRun":{"command":"todo remove 3 --confirm 3"}}`
- [ ] `todo add x --dry-run --json` ends stderr with `{"dryRun":{"command":"todo add x"}}`; a dry run with `--fields` hands back a command without it
- [ ] A dry run from `--input @file` hands back explicit flags
- [ ] Running the returned destructive command deletes the todo
- [ ] Root help's output contract describes `{"dryRun":{"command"}}`
- [ ] `destructive-guard` fails a fixture whose `dryRun.command` names another command or lacks `--confirm`, and never runs that command
- [ ] ADR 0010's status is `accepted`
- [ ] A `### Changed` line starting with `**Breaking:**` in CHANGELOG: scripts reading `.dryRun === true` must read `.dryRun.command`
