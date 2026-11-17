# 02: `usage-exit` and `stdin-closed`, and generic checks for any binary

Status: ready-for-agent

**What to build:** The `usage-exit` and `stdin-closed` checks, and the fallback for a binary whose `--schema` is not agentcli-shaped: only unknown command, unknown flag and `--help` run. See `../spec.md`.

**Blocked by:** 01

- [ ] A fake binary that exits 1 on an unknown flag fails `usage-exit`
- [ ] A fake binary that waits on stdin fails `stdin-closed` after `STDIN_DEADLINE_MS`, and the process is killed
- [ ] A binary with no `--schema` gets only the generic checks, and the report says which ran
- [ ] The example CLI still returns no failures
