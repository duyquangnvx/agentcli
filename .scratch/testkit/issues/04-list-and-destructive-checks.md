# 04: List Commands in `--schema`, `list-limit` and `destructive-guard`

Status: ready-for-agent

**What to build:** `--schema` marks a List Command with `list: { limit }`. The `list-limit` check calls a List Command's first example plus `--limit 1`; the `destructive-guard` check runs a `destructive` example with no confirmation flag, without the caller's `env`, in the temporary folder. `render` stops adding `--yes`. See `../spec.md`.

**Blocked by:** 01

- [ ] `todo --schema` shows `list: { limit }` on the List Command and on no other
- [ ] The example's conformance test passes a `TODO_FILE` fixture with more than one open item, and `ran` lists `list-limit`
- [ ] A fake List Command that ignores `--limit` fails `list-limit`; one whose `next.command` names no known command fails too
- [ ] `todo remove --help` and `todo --schema` show `remove`'s examples without `--yes`
- [ ] A fake `destructive` command that runs without confirmation fails `destructive-guard`; a fake binary records the check never passed it the caller's `env`
- [ ] A `### Added` line in CHANGELOG for the `list` key in `--schema`, and a `### Changed` line for examples without `--yes`
