# 02: `setup` installs the CLI and its skill

Status: ready-for-agent

**What to build:** `setup`: plan/apply that installs `<name>@latest` globally from anywhere (npx, global, linked) and copies the skill from the installed package to `~/.agents/skills/<skill>`, linking each `links` folder to it, falling back to a copy when a symlink fails. Its first example is the Setup Line. `docs/how-to/ship-a-cli.md` and README's "Guides". See `../spec.md`.

**Blocked by:** 01

- [ ] `setup --dry-run` lists the install and every copy and link without touching the scratch `home`
- [ ] `setup` copies from the installed package dir, not the running one; an earlier copy or link at a target is replaced
- [ ] `~/.claude/skills/<skill>` is a relative symlink to `../../.agents/skills/<skill>`; a failing symlink falls back to a copy
- [ ] Without `skill`, `setup` only installs and `skill` is `null`
- [ ] `setup --help` shows the Setup Line as its first example
- [ ] `ship-a-cli.md` ` ```ts ` blocks pass `test:pack`; README links it; CHANGELOG line
