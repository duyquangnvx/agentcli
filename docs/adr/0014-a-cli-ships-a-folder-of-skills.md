---
status: accepted, amended by ADR 0044
---

# A CLI declares its Skills and docs in `package.json`, and owns the Skills it installed

Amended by [ADR 0044](0044-createcli-finds-its-package-from-the-calling-module.md): `createCli` finds the `package.json` from `packageFrom`, the calling module, in place of `packageDir`.

Amends [ADR 0009](0009-setup-installs-with-the-npm-beside-node.md), which installed one Skill named by `globalSetup`. A CLI's `package.json` declares `"agentcli": { "skills": [...], "docs": "docs" }`: a list of folders, each holding `SKILL.md`, and one docs folder. `createCli` reads `docs` from it through `packageDir`, and setup and `checkDocs` read `skills`; it is the one place each is declared; `globalSetup()` takes no paths. It lives in `package.json` rather than on `createCli` because `update` runs the old version's code: the old process reads the new version's list from the registry (which keeps custom fields), so `update --dry-run` can name what will change, and ADR 0009's choice not to run the new install stands. A folder convention such as "every folder under `skills/`" would contradict the rule that a CLI is greppable with no file-system conventions. Setup checks that each Skill holds `SKILL.md`, that Skill names are unique, and that every Skill path is in `package.json` `files`; `createCli` checks the same for the docs path with the other issues of ADR 0002, so a path declared but not shipped fails on the first run.

`setup` installs every declared Skill and records, in `skills.json` in the CLI's config folder, the CLI's version and each Skill's name with every folder and link it made. `update` installs new ones, replaces recorded ones and removes those the new version no longer declares, links included, so an agent never follows a dropped Skill. A CLI upgraded outside `update` leaves the recorded version behind; `update` then syncs the Skills even with nothing to install. `setup` and `update` refuse to replace a Skill folder or link they did not record, failing as `SKILL_CONFLICT`, because `~/.agents/skills/` and each harness's folder are shared by every CLI. [ADR 0024](0024-setup-adopts-the-same-skill-installed-earlier.md) amends this: they adopt an unrecorded Skill that is the same Skill, installed earlier.

Docs ship once, in the package. Each installed Skill gets `docs` as a symlink to the installed package's docs folder, or a copy where a link cannot be made, so `SKILL.md` links `docs/deploy.md` relatively and the harness resolves it with no extra call. A Skill holding its own `docs` folder is a setup issue. Root `--help` and `--schema` also name the docs folder, for a CLI run through `npx` or as a dependency, where `setup` never ran. [ADR 0017](0017-a-skill-points-at-the-installed-docs.md) replaces the link: a Skill now reaches the docs through `--version`, and a Skill may hold a `docs` folder.

The CLI never names its Skills: not in help, `--schema` or `ctx.cli`. A Skill is how an agent finds the CLI; once the agent is calling it, that job is done and the workflows come from the docs. So the kernel knows docs and nothing about Skills ([kernel spec](../../.scratch/kernel/spec.md), Package metadata).

The layout matches Vercel's `skills` CLI, which keeps a canonical copy in `~/.agents/skills/<name>`, links it into each harness's folder and never replaces a folder it did not create, so both can install on one machine. A Skill under `skills/<name>` in the package is also found by its `experimental_sync` when the CLI is a project dependency.

## Considered Options

- Skills and docs as `createCli` options: rejected, an old `update` cannot read the new version's options without running it.
- Running the newly installed CLI to sync its own Skills: rejected, as in ADR 0009.
- A folder convention for Skills: rejected, as above.
- Paths given separately to `globalSetup` and `checkDocs`: rejected, three copies of one fact.
- `references/` inside each Skill instead of shipped docs: rejected, Skills sharing a guide would each hold a copy.
- A `docs` command: rejected, the files are on disk and an agent reads files.
- `setup --skills a,b` to install a subset: rejected, an interface nobody can choose well.
- Installing through Vercel's `skills` CLI (`npx skills add <package> -g`): rejected, it installs the Skill but not the CLI, so the two drift apart; it adds a networked runtime dependency, and `update` would lose the record of what to remove.
- The top-level `skills` field of `package.json`: rejected, that field already means a list of Skills hosted elsewhere, with local paths forbidden (antfu's skills-npm spec).
- Requiring Skill names to start with the CLI's name: rejected as a rule; the how-to recommends it, and `SKILL_CONFLICT` catches what it would prevent.
