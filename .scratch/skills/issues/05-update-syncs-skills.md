# 05: `update` adds, replaces and removes Skills

Status: resolved

**What to build:** One sync against the record, run by `setup` and `update`: add, replace, remove exactly the recorded paths. `update --dry-run` reads the latest version's list from the registry. The stale-Skills line in root `--help`. See `../spec.md` "Syncing Skills".

**Blocked by:** 03, 04

- [x] v1 declares `tracker` and `tracker-old`, v2 declares `tracker` and `tracker-admin`: after `update`, `tracker-old` and its link are gone, `tracker-admin` is installed, `tracker` is v2's
- [x] Re-running `setup` after a version dropped a Skill removes it
- [x] `update --dry-run` from v1 lists v2's add, replace and remove (fake `npm view`) without changing anything
- [x] A link recorded under a `CLAUDE_CONFIG_DIR` no longer set is still removed; a recorded copy changed since install is left and listed as `kept`
- [x] Without `skills.json`, `update` installs the CLI and touches no skill folder
- [x] With the record at v1 and the CLI already at v2 from `npm i -g`, `update` syncs and rewrites the record to v2
- [x] Root `--help` of a global install shows the stale-Skills line while the record and running version differ, and not once they match; an `npx` run never shows it
- [x] A `### Changed` line in CHANGELOG
