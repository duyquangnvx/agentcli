# 02: `globalSetup()` reads `ctx.cli`; `setup` installs every Skill and records it

Status: ready-for-agent

**What to build:** `globalSetup()` without `packageDir` and `skill`, its commands reading `ctx.cli`; `setup`'s static description, the run-time `NOT_GLOBAL_INSTALL` hint, and `setupLineOf(packageDir, { registry? })`; `setup` installing every declared Skill from the installed package and writing `skills.json` in the config folder from `src/home.ts`. See `../spec.md` "`globalSetup`" and "Syncing Skills".

**Blocked by:** 01

- [ ] Declaring `skills/tracker` and `skills/tracker-admin` copies both to `~/.agents/skills/` and links them in `~/.claude/skills/`
- [ ] `skills.json` holds the version and, per Skill, the copy and link paths written; with no Skills it holds `skills: {}`
- [ ] With `XDG_CONFIG_HOME` set, `skills.json` is under it
- [ ] `setup --dry-run` lists the Skills it would install
- [ ] `setup --help` shows no Setup Line; `update` from a non-global install still has the Setup Line as its hint
- [ ] `setupLineOf(packageDir)` returns the line `setupLine` did
- [ ] `setup` in a CLI without `packageDir` fails as `INTERNAL`, naming the option
- [ ] `docs/how-to/ship-a-cli.md` updated; a `**Breaking:**` line in CHANGELOG for `globalSetup`'s removed options and `setupLine`, saying a machine set up before should remove `~/.agents/skills/<name>` and re-run `setup`
