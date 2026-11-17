# 01: Declare Skills and docs on `createCli`; `setup` installs every Skill

Status: ready-for-agent

**What to build:** `packageDir`, `skills` and `docs` on `createCli` with their `createCli` issues; `ctx.cli`; `globalSetup()` without paths, reading `ctx.cli`; `setup` installing every declared Skill, recording them in `~/.config/<cli>/skills.json`, failing `SKILL_CONFLICT` on an unrecorded folder in the way. See `../spec.md`.

**Blocked by:** None

- [ ] Declaring `skills/tracker` and `skills/tracker-admin` copies both to `~/.agents/skills/` and links them in `~/.claude/skills/`
- [ ] A Skill folder without `SKILL.md`, two Skills with one base name, a Skill with its own `docs` folder, and a path missing from `files` are each a `createCli` issue
- [ ] No `skills`: `setup` installs the CLI and touches no skill folder
- [ ] An existing `~/.agents/skills/tracker` not in the record fails `SKILL_CONFLICT`, exit 1, and is left as it was
- [ ] `setup --dry-run` lists the Skills it would install
- [ ] A command reads `ctx.cli.version`
- [ ] `globalSetup({ then: login })` gives `setup` data `then: "acme login"`
- [ ] With `CLAUDE_CONFIG_DIR` set, the default link goes under it
- [ ] `docs/how-to/ship-a-cli.md` updated; a `**Breaking:**` line in CHANGELOG for `globalSetup`'s removed options
