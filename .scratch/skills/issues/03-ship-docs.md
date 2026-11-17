# 03: Ship docs and reach them from each Skill

Status: ready-for-agent

**What to build:** Each installed Skill gets `docs`, a relative symlink to the installed package's docs folder or a copy where a link fails, recopied by `update`. Root `--help` ends with the docs path and each file's heading; `--schema` adds `docs`. See `../spec.md`.

**Blocked by:** 01

- [ ] After `setup`, `~/.agents/skills/tracker/docs/deploy.md` reads the installed package's `docs/deploy.md`
- [ ] With symlinks failing (fake), `docs` is a copy, and `update` replaces it with the new version's
- [ ] `acme --help` ends with `Docs: <path>` and one line per file with its first heading; a CLI without `docs` shows neither
- [ ] `acme --schema` has `docs: { path, files }`
- [ ] An `### Added` line in CHANGELOG
