# Skills and docs

Status: ready-for-agent

The setup half is built by [the setup package spec](../setup-package/spec.md), which records where the port departs from it.

## Why

`globalSetup` takes one Skill folder, a renamed Skill stays behind on the machine, and a CLI has no way to ship reference docs an agent can find from its Skill. See [ADR 0014](../../docs/adr/0014-a-cli-ships-a-folder-of-skills.md), which moves to `accepted` when the last ticket here lands. Sprint 2b of [the completion map](../completion/map.md).

The kernel parts are superseded by [the kernel spec](../kernel/spec.md) (Package metadata): the kernel reads only `agentcli.docs`, never names Skills, and the Skill checks and stale-Skills notice move to the setup package.

## Decisions

### Declaring

- The CLI's `package.json` declares them: `"agentcli": { "skills": ["skills/acme", "skills/acme-admin"], "docs": "docs" }`. Paths are relative to the package root. A Skill's name is its folder's base name. Both keys are optional. Being data in the package, the list is readable by an older `update` from the installed package and, for its dry run, from the registry (`npm view <name>@latest agentcli --json`); the registry keeps custom top-level fields.
- `createCli({ ..., packageDir })` reads that field. With `packageDir`, `version` comes from `package.json`: the `version` option and `packageDir` are exclusive in the type. `name` stays required: it is the CLI's command name, which differs from the package name and is one of possibly several `bin` entries.
- `createCli` reports, with its other issues: an `agentcli` field of the wrong shape, a Skill folder without `SKILL.md`, two Skills with one name, a Skill holding its own `docs` folder, and a declared path not covered by `package.json` `files`. A path is covered when a `files` entry equals it or one of its parent folders, or is a glob (not matched); with no `files` field everything is covered.
- `ctx.cli` is a read-only `{ name, version, packageDir, skills, docs }` on every command's context.

### `globalSetup`

- `globalSetup()` drops `packageDir` and `skill`; `setup` and `update` read `ctx.cli`. `registry`, `npm`, `home` and `links` stay. Run in a CLI without `packageDir`, either command fails as `INTERNAL`, naming the missing option.
- `setup --help` has a static description and no Setup Line. The `NOT_GLOBAL_INSTALL` hint is built at run time from `ctx.cli`. `agentcli/setup` exports `setupLineOf(packageDir, { registry? })` for a README test; `globalSetup` no longer returns `setupLine`.
- `setup` and `update` declare an optional `CLAUDE_CONFIG_DIR` env (ADR 0003). The default link folder is `$CLAUDE_CONFIG_DIR/skills` when it is set, else `~/.claude/skills`.

### Syncing Skills

- `setup` and `update` run one sync against the record: install declared Skills not recorded, replace recorded ones, remove recorded ones no longer declared. Each Skill is a copy in `~/.agents/skills/<name>` and a link in each `links` folder, as ADR 0009 did for one. Both read the declared list from the **installed** package.
- The record is `skills.json` in the CLI's config folder (`$XDG_CONFIG_HOME/<cli>`, else `~/.config/<cli>`, from the internal `src/home.ts` shared with the env file and tokens): `{ version, skills: { <name>: { copy, links: [<path>] } } }`, the paths the sync wrote. `setup` always writes it, `skills: {}` included.
- Removing deletes exactly the recorded paths, a link only while it still points at the recorded copy. A recorded copy whose content differs from what was installed is left in place and listed in the data as `kept`.
- Any path a sync would write, copy or link, that exists and is not in the record fails the call as `SKILL_CONFLICT` (Exit Class `failure`, in `SETUP_ERRORS`), checked in `plan` so nothing is installed. `details.path` names it; the hint reads "remove `<path>` if it is an older copy of this Skill, then re-run `<cli> setup`".
- `update` with no record installs the CLI and leaves Skills alone.
- A CLI upgraded outside `update` (`npm i -g`) leaves the recorded version different from the running one. `update` then syncs even though the CLI is already the latest. While the two differ and the running `packageDir` is the global install, root `--help` shows `Skills from v<recorded>; run <cli> update`. Nothing goes to stderr, so ADR 0006's last line stays the framework's.
- `--dry-run` on both lists the Skills to add, replace and remove; `update`'s reads the list from the registry.

### Docs

- Each installed Skill gets `docs`, a relative symlink to the installed package's docs folder, or a copy where a link cannot be made; a sync recopies a copy. `SKILL.md` links `docs/<file>.md`.
- Root `--help` ends with `Docs: <absolute path>` and each top-level file's path and first heading. `--schema` adds `docs: { path, files: [{ path, title }] }` and `skills: [{ name, path }]`, for a CLI run through `npx` or as a dependency, where `setup` never ran.

### Elsewhere

- [docs-lint](../docs-lint/spec.md): `checkDocs` reads the declared Skills and docs, and checks relative links.
- The example gets a private `example/package.json` (`name: "todo"`, `files: ["skills", "docs"]`, `agentcli: { skills: ["skills/todo"], docs: "docs" }`) and `packageDir: example/`. Its Skill, `example/skills/todo/SKILL.md`, is the one the [eval](../eval/spec.md)'s with-Skill mode installs.
- `docs/how-to/ship-a-cli.md` describes declaring Skills and docs, recommends one Skill per CLI, named after it, split only for genuinely separate jobs, and says a Skill points to `--help` and `--schema` instead of copying flag lists. It recommends the path `skills/<name>`, the folder convention of Vercel's `skills` CLI, so a project that depends on the CLI gets its Skills from `npx skills experimental_sync`; `createCli` does not require it. It says a `SKILL.md` that links `docs/` also says `<cli> --help` names the docs folder, since a Skill installed by another tool has no `docs` link.

## Out of scope

- Installing a subset of Skills.
- Skills for a dependency install (`skill install` in a project): Vercel's `skills experimental_sync` covers it for Skills under `skills/<name>`.
- Installing through Vercel's `skills` CLI: see ADR 0014.
