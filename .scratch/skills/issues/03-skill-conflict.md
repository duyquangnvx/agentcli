# 03: `SKILL_CONFLICT` on a path the CLI did not record

Status: ready-for-agent

**What to build:** In `plan` of `setup` and `update`, any copy or link path the sync would write that exists and is not in `skills.json` fails as `SKILL_CONFLICT` (failure), declared in `SETUP_ERRORS`. See `../spec.md` "Syncing Skills".

**Blocked by:** 02

- [ ] An existing `~/.agents/skills/tracker` not in the record fails `setup`, exit 1, with the path in `details` and the "remove `<path>` … re-run" hint; the folder is unchanged and nothing is installed
- [ ] The same for an existing `~/.claude/skills/tracker` with no copy in the way
- [ ] `update` installing a newly declared Skill over an unrecorded folder fails the same way
- [ ] A `### Added` line in CHANGELOG
