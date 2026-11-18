# 07: Reach the docs from each installed Skill

Status: resolved

**What to build:** Each installed Skill gets `docs`, a relative symlink to the installed package's docs folder or a copy where a link fails, recopied by a sync. ADR 0014 moves to `accepted`. See `../spec.md` "Docs".

**Blocked by:** 05, 06

- [x] After `setup`, `~/.agents/skills/tracker/docs/deploy.md` reads the installed package's `docs/deploy.md`
- [x] With symlinks failing (fake), `docs` is a copy, and `update` replaces it with the new version's
- [x] ADR 0014 is `accepted`
- [x] An `### Added` line in CHANGELOG
