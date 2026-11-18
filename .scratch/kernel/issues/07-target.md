# 07: destructive commands and Target

Status: ready-for-agent

Blocked by: 06

**What to build:** `target` on `defineCommand`, `--confirm` added to `destructive` input through `compile`, gates 1 and 3, `CONFIRMATION_REQUIRED`/`CONFIRMATION_MISMATCH`, `--confirm` only in the `dryRun` line, `run` hints rendering a destructive call with `--dry-run`. See target spec and ADR 0010.

- [ ] Behaviours: the Target lines of Write commands and dry run
- [ ] `examples/todo remove` declares `target: "id"`
- [ ] An `## Unreleased` line in CHANGELOG when a caller or author notices the change
