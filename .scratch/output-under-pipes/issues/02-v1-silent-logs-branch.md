# 02: The V1 silent-logs branch

Status: resolved

**What to build:** branch `variant/v1-silent-logs` where, off a TTY, `ctx.log` writes nothing unless the global `--verbose` is given. On a TTY, logs are as today. Framework Lines are always written. `--verbose` appears in root `--help`. See `../spec.md` (Variants to measure). The branch is local, from `dev`, never pushed or merged; commit on it, not on `dev`.

- [x] `TODO_FILE=<scratch> pnpm example add x` piped prints no log line; with `--verbose` it prints `Saved todo …` on stderr
- [x] `pnpm eval run --dry-run --ref dev --ref variant/v1-silent-logs --task 2 --task 4 --task 5 --mode with-skill` (with a placeholder token) plans 30 runs

**Blocked by:** —

Built on the local branch at 3056042; the dry runs plan 30 (V1) and 45 (V2) runs.
