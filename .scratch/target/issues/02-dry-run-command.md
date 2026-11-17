# 02: A destructive dry run hands back the confirmed call

Status: ready-for-agent

**What to build:** The dry run of a `destructive` command ends stderr with `{"dryRun":{"command":…}}`, the call with `--confirm` set, and prints `run: <command>` on a TTY. `RunResult.dryRun` carries it. The testkit's `destructive-guard` runs the dry run's command shape against `--schema`. ADR 0010 moves to `accepted`. See `../spec.md`.

**Blocked by:** 01

- [ ] `todo remove 3 --dry-run` ends stderr with `{"dryRun":{"command":"todo remove 3 --confirm 3"}}`
- [ ] `todo add x --dry-run` still ends with `{"dryRun":true}`
- [ ] Running the returned command deletes the todo
- [ ] A `### Changed` line in CHANGELOG
