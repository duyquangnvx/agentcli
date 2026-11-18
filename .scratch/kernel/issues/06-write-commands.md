# 06: write commands and dry run

Status: ready-for-agent

Blocked by: 05

**What to build:** `Shape` `write`: `plan`/`apply`, `--dry-run` gate, the `dryRun: { command }` line, `output` required on `write`, `ctx.fetch` read-only during `plan`. See ADR 0001 and target (Dry run).

- [ ] Behaviours: Write commands and dry run, except the Target lines
- [ ] `examples/todo add` and `done` run, and dry-run, on the new kernel
- [ ] An `## Unreleased` line in CHANGELOG when a caller or author notices the change
