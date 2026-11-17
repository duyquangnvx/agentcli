# 04: List Commands in `--schema`, `list-limit` and `destructive-guard`

Status: ready-for-agent

**What to build:** `--schema` marks a List Command with `list: { limit }`. The `list-limit` check calls it with `--limit 1`; the `destructive-guard` check runs a `destructive` example without its confirmation flag. See `../spec.md`.

**Blocked by:** 01

- [ ] `todo --schema` shows `list: { limit }` on the List Command and on no other
- [ ] A fake List Command that ignores `--limit` fails `list-limit`; one whose `next.command` names no known command fails too
- [ ] A fake `destructive` command that runs without confirmation fails `destructive-guard`
- [ ] An `### Added` line in CHANGELOG for the `list` key in `--schema`
