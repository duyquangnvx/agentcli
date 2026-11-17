---
status: proposed
---

# A CLI declares its Skills and docs on `createCli`, and owns the Skills it installed

Amends [ADR 0009](0009-setup-installs-with-the-npm-beside-node.md), which installed one Skill named by `globalSetup`. `createCli` takes `packageDir`, `skills` (a list of folders, each holding `SKILL.md`) and `docs` (one folder), and is the one place help, `checkDocs` and `setup` read them from; `globalSetup()` takes no paths and reads them, with name and version, from `ctx.cli`. A folder convention such as "every folder under `skills/`" would contradict the rule that a CLI is greppable with no file-system conventions, and per-tool options would state the same paths three times. `createCli` checks, with the other issues of ADR 0002, that each Skill holds `SKILL.md`, that Skill names are unique, and that every declared path is in `package.json` `files`, so a path declared but not shipped fails on the first run.

`setup` installs every declared Skill and records the names and the CLI's version in `~/.config/<cli>/skills.json`. `update` installs new ones, replaces recorded ones and removes those the new version no longer declares, links included, so an agent never follows a dropped Skill. A CLI upgraded outside `update` leaves the recorded version behind; `update` then syncs the Skills even with nothing to install, and root `--help` names the gap until it does. `setup` refuses to replace a Skill folder it did not record, failing as `SKILL_CONFLICT`, because `~/.agents/skills/` is shared by every CLI.

Docs ship once, in the package. Each installed Skill gets `docs` as a symlink to the installed package's docs folder, or a copy where a link cannot be made, so `SKILL.md` links `docs/deploy.md` relatively and the harness resolves it with no extra call. A Skill holding its own `docs` folder is a `createCli` issue. Root `--help` and `--schema` also name the docs folder, for a CLI run through `npx` or as a dependency, where `setup` never ran.

## Considered Options

- A folder convention for Skills: rejected, as above.
- Paths given separately to `globalSetup` and `checkDocs`: rejected, three copies of one fact.
- `references/` inside each Skill instead of shipped docs: rejected, Skills sharing a guide would each hold a copy.
- A `docs` command: rejected, the files are on disk and an agent reads files.
- `setup --skills a,b` to install a subset: rejected, an interface nobody can choose well.
- Requiring Skill names to start with the CLI's name: rejected as a rule; the how-to recommends it, and `SKILL_CONFLICT` catches what it would prevent.
