# 06: Name the docs in root `--help` and `--schema`

Status: ready-for-agent

**What to build:** Root `--help` ends with the docs path and each top-level file's heading; `--schema` adds `docs` and `skills`. The example gets `example/docs/`. See `../spec.md` "Docs".

**Blocked by:** 01

- [ ] `acme --help` ends with `Docs: <path>` and one line per top-level file with its first heading; a CLI without `docs` shows neither
- [ ] `acme --schema` has `docs: { path, files }` and `skills: [{ name, path }]`
- [ ] `example/docs/` holds at least one guide linked from `example/skills/todo/SKILL.md`, which also says `todo --help` names the docs folder
- [ ] An `### Added` line in CHANGELOG
