# 04: List and destructive checks

Status: ready-for-agent

Blocked by: 03

**What to build:**

- `list-limit`:
  - It runs a List Command's first example once more with `--limit 1`.
  - That call returns at most one item.
  - Its `next.command`, when present, parses to a command in `--schema`.
  - Only a read List Command ever gets `--limit`.
- `destructive-guard`, as the target spec decides:
  - A destructive example must carry no `--confirm`. Run without `--dry-run`, without the caller's env and in the temporary folder, it must exit 2 with `CONFIRMATION_REQUIRED`.
  - The dry run's `dryRun.command` must parse to the same command path and carry `--confirm`. It is never run.

See the testkit spec (Checks) and the target spec (Testkit). Close kernel ticket 07's deferred item by pointing it here.

- [ ] Behaviours: List and destructive
- [ ] An `## Unreleased` line in CHANGELOG
