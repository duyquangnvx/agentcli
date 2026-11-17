# 02: `update` adds, replaces and removes Skills

Status: ready-for-agent

**What to build:** `update`, when `skills.json` exists, installs Skills the latest version declares that are new, replaces recorded ones, removes recorded ones no longer declared with their links, and rewrites the record. With no record it leaves Skills alone. ADR 0014 moves to `accepted`. See `../spec.md`.

**Blocked by:** 01

- [ ] v1 declares `tracker` and `tracker-old`, v2 declares `tracker` and `tracker-admin`: after `update`, `tracker-old` and its link are gone, `tracker-admin` is installed, `tracker` is v2's
- [ ] `update --dry-run` lists add, replace and remove without changing anything
- [ ] Without `skills.json`, `update` installs the CLI and touches no skill folder
- [ ] A Skill folder another CLI recorded is never removed
- [ ] With the record at v1 and the CLI already at v2 from `npm i -g`, `update` syncs the Skills and rewrites the record to v2
- [ ] While the record and the running version differ, root `--help` shows the stale-Skills line; once they match it does not
- [ ] A `### Changed` line in CHANGELOG
