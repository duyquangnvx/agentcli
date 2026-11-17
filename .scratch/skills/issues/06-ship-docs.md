# 06: Ship docs and reach them from each Skill

Status: ready-for-agent

**What to build:** Each installed Skill gets `docs`, a relative symlink to the installed package's docs folder or a copy where a link fails, recopied by a sync. Root `--help` ends with the docs path and each top-level file's heading; `--schema` adds `docs` and `skills`. The example gets `example/docs/`. ADR 0014 moves to `accepted`. See `../spec.md` "Docs".

**Blocked by:** 05

- [ ] After `setup`, `~/.agents/skills/tracker/docs/deploy.md` reads the installed package's `docs/deploy.md`
- [ ] With symlinks failing (fake), `docs` is a copy, and `update` replaces it with the new version's
- [ ] `acme --help` ends with `Docs: <path>` and one line per top-level file with its first heading; a CLI without `docs` shows neither
- [ ] `acme --schema` has `docs: { path, files }` and `skills: [{ name, path }]`
- [ ] `example/docs/` holds at least one guide linked from `example/skills/todo/SKILL.md`
- [ ] An `### Added` line in CHANGELOG
