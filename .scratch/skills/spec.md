# Skills and docs

Status: ready-for-agent

## Why

`globalSetup` takes one Skill folder, a renamed Skill stays behind on the machine, and a CLI has no way to ship reference docs an agent can find from its Skill. See [ADR 0014](../../docs/adr/0014-a-cli-ships-a-folder-of-skills.md), which moves to `accepted` when this lands. Sprint 2b of [the completion map](../completion/map.md).

## Decisions

### Declaring

- `createCli({ ..., packageDir, skills: ["skills/acme", "skills/acme-admin"], docs: "docs" })`. Paths are relative to `packageDir`. A Skill's name is its folder's base name. All three are optional; `skills` and `docs` need `packageDir`.
- `createCli` reports, with its other issues: a Skill folder without `SKILL.md`, two Skills with one name, a Skill holding its own `docs` folder, and a declared path not covered by `package.json` `files`.
- `ctx.cli` is a read-only `{ name, version, packageDir, skills, docs }` on every command's context.
- `globalSetup()` drops `packageDir` and `skill`; `setup` and `update` read `ctx.cli`. `registry`, `npm`, `home` and `links` stay.
- `globalSetup({ then: login })` names the command an operator runs after `setup`, typed as a command; `setup`'s data carries `then`, rendered by the Command Line module. Not `next`: it points at a write (ADR 0012).
- The default link folder is `$CLAUDE_CONFIG_DIR/skills` when that variable is set, else `~/.claude/skills`.

### Installing Skills

- `setup` installs every declared Skill: a copy in `~/.agents/skills/<name>` and a link in each `links` folder, as ADR 0009 did for one. It records the names and the CLI's version in `~/.config/<cli>/skills.json`.
- A Skill folder already present and not in that record fails the call as `SKILL_CONFLICT`, exit 1, naming the path; nothing is replaced.
- `update`, once `setup` has run, installs new Skills, replaces recorded ones, removes recorded ones no longer declared (links included), and rewrites the record. With no record it leaves Skills alone.
- A CLI upgraded outside `update` (`npm i -g`, `npx …@latest`) leaves the recorded version behind the running one. `update` then syncs the Skills even though the CLI is already the latest, and root `--help` shows `Skills from v<recorded>; run <cli> update` while the two differ. Nothing is written to stderr, so ADR 0006's last line stays the framework's.
- `--dry-run` on both lists the Skills to add, replace and remove.

### Docs

- Each installed Skill gets `docs`, a relative symlink to the installed package's docs folder, or a copy where a link cannot be made; `update` recopies a copy. `SKILL.md` links `docs/<file>.md`.
- Root `--help` ends with `Docs: <absolute path>` and each file's path and first heading; `--schema` adds `docs: { path, files: [{ path, title }] }`.

### Elsewhere

- [docs-lint](../docs-lint/spec.md): `checkDocs(cli)` reads the declared Skills and docs, and checks relative links.
- The example declares `skills: ["skills/todo"]` and `docs: "docs"`, used by the [eval](../eval/spec.md)'s with-Skill mode.
- `docs/how-to/ship-a-cli.md` describes declaring Skills and docs, and recommends naming Skills after the CLI.

## Out of scope

- Installing a subset of Skills.
- Skills for a dependency install (`skill install` in a project).
