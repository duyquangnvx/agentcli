# 02: Effect gates before input and env

Status: ready-for-agent

**What to build:** `--dry-run` on a `read` command and a `destructive` command without `--yes` fail before input and env are checked, since they depend only on the command line.

**Blocked by:** None

- [x] A destructive call missing `--yes` and a declared variable fails `CONFIRMATION_REQUIRED`
- [x] `--dry-run` on a read command with invalid input fails `DRY_RUN_UNSUPPORTED`
