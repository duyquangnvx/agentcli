# 01: Declare Skills and docs in `package.json`; `createCli` reads them

Status: ready-for-agent

**What to build:** `createCli({ packageDir })` reading the `agentcli` field of `package.json`, with its `createCli` issues and `version` taken from `package.json`; `ctx.cli`. The example gets `example/package.json` and `example/skills/todo/SKILL.md`. See `../spec.md` "Declaring".

**Blocked by:** None

- [ ] A command returning `ctx.cli` prints `{ name, version, packageDir, skills, docs }`, with `version` from `package.json`
- [ ] Passing both `version` and `packageDir` is a type error
- [ ] An `agentcli` field of the wrong shape, a Skill folder without `SKILL.md`, two Skills with one base name, a Skill with its own `docs` folder, and a path not covered by `files` are each a `createCli` issue
- [ ] A path covered by a parent folder in `files`, by a glob entry, or by a missing `files` field is not an issue
- [ ] The example CLI declares `skills/todo` and `docs`, and `ctx.cli.skills` lists it
- [ ] An `### Added` line in CHANGELOG
