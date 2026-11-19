# 03: Skill sync

Status: ready-for-agent

Blocked by: 02

**What to build:** Build the internal Skill sync that `setup` and `update` run:

- Read `agentcli.skills` from the installed package, and from the registry for a dry run.
- Export `skillIssues(packageDir)`. `setup` fails as `SKILL_INVALID` in `plan` when it reports issues.
- Copy each Skill into `~/.agents/skills`, swapped in once complete. Link it in each `links` folder (`$CLAUDE_CONFIG_DIR/skills` or `~/.claude/skills`), falling back to a copy.
- Keep the `skills.json` record in `configDir`.
- `SKILL_CONFLICT` in `plan`; `SKILL_MISSING`.
- Remove only recorded paths, and list a changed copy or a repointed link as `kept`.
- `update` syncs when the record's version differs from the running version, and leaves Skills alone with no record.
- The dry run lists adds, replacements and removals.

Export `isShipped(path, files)` from the kernel and record it under Author API in `../../kernel/spec.md`. See the skills spec (Syncing Skills) and `../spec.md` (Kernel change, Skills and docs sync).

- [ ] Behaviours: Skill checks, Skill sync
- [ ] An `## Unreleased` line in CHANGELOG
