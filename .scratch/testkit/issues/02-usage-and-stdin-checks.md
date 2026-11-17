# 02: `help`, `usage-exit` and `stdin-closed`, and generic checks for any binary

Status: ready-for-agent

**What to build:** The `help`, `usage-exit` and `stdin-closed` checks, and the fallback for a binary whose `--schema` is not agentcli-shaped: only `help` and `usage-exit` run. `stdin-closed` runs every example with stdin an open pipe the parent never writes. See `../spec.md`.

**Blocked by:** 01

- [ ] A fake binary whose `--help` exits 1 or prints nothing fails `help`
- [ ] A fake binary that exits 1 on an unknown flag fails `usage-exit`
- [ ] A fake binary that reads stdin to the end fails `stdin-closed` after `CALL_DEADLINE_MS`, and its process group is killed
- [ ] The same fake binary passes when its stdin is EOF, in the other checks
- [ ] A binary with no `--schema` gets only the generic checks, and `ran` lists only `help` and `usage-exit`
- [ ] The example CLI still returns no failures
