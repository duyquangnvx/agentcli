# `agentcli/setup`: a CLI installs itself and its skill

Status: ready-for-agent

Built by [the setup package spec](../setup-package/spec.md), which ports it onto the rewritten kernel as `@duyquangnvx/agentcli-setup` and records where the port departs from it.

## Why

An agent can only call a CLI that is on `PATH`, and it only calls it well with the CLI's skill loaded. Getting both onto a machine takes several hand-typed steps today:

- install the package globally from the right registry;
- copy the skill to where each agent harness reads skills;
- later, upgrade both together.

Each step goes wrong in practice. These lessons come from the earlier `@duyquangnvx/agent-cli` and the CLIs built on it, such as `image-gen` and `zps-godot`:

- Under nvm, the `npm` on `PATH` may belong to another Node, so the new version lands beside the old one.
- The skill is forgotten, so the agent drives a new CLI with an old skill.

`agentcli/setup` gives any CLI built on agentcli two commands, `setup` and `update`, so one pasted sentence takes a machine from nothing to a working CLI with its skill. The first consumer is `ztask`, but nothing here names a company, a registry or a harness beyond the defaults below.

## Decisions

### The entry

```ts
import { globalSetup } from "agentcli/setup";

const { setup, update } = globalSetup();

createCli({
  ...,
  packageDir: fileURLToPath(new URL("..", import.meta.url)),
  commands: { ...others, setup, update },
});
```

- `setup` and `update` read the package's `name`, `version`, `publishConfig.registry` and declared Skills from `ctx.cli`, set by `createCli`'s `packageDir`. Declaring Skills and syncing them is [skills](../skills/spec.md).
- `src/setup/` imports only `../index.ts`, the internal `../home.ts` (the config folder), its own files, `zod` and Node builtins. `zod` is a peer dependency every consumer already has, so agentcli does not re-export it. The rest of `src/` never imports `./setup/`. A Biome rule enforces both, as `.scratch/architecture/spec.md` item 4 says.
- `package.json` adds `"./setup"` to `exports`. `test-pack.ts` imports `agentcli/setup` from the packed package and builds a CLI with it.

### The Setup Line

The sentence an Operator pastes to an agent, or runs, on a machine with nothing installed:

```
npx -y <registry flag> <name>@latest setup
```

- `<registry flag>` comes from `publishConfig.registry` when there is one: `--@scope:registry=<url>` for a scoped name, `--registry=<url>` otherwise. Without one, there is no flag.
- `globalSetup`'s `registry` option replaces `publishConfig.registry` for installing, for a package that publishes to one registry, such as a project registry, and is installed from another, such as a group-wide proxy.
- `setup`'s help does not show it: an agent reading it already has the CLI. `update`'s `NOT_GLOBAL_INSTALL` hint carries it, built at run time.
- `agentcli/setup` exports `setupLineOf(packageDir, { registry? })`, so a test can check that the README and the Skill hold it.

### `setup`

`effect: "write"`, so `--dry-run` shows the plan (ADR 0001).

- `plan`:
  - asks the registry for `<name>@latest` with `npm view`;
  - finds the npm global prefix as npm resolves it, printed by a child of `npm exec -g` in a pinned shell (`/bin/sh`, or `cmd.exe` on Windows), since npm redacts UUID-like strings in all it prints itself, `npm prefix -g` included; global mode keeps a project's `.npmrc` and workspaces out of it, and anything but one absolute path is `NPM_FAILED` with what npm printed in `details.stdout`;
  - plans the Skill sync of [skills](../skills/spec.md);
  - returns `{ package, from, latest, prefix }` with the sync's add, replace and remove.
- `apply`:
  1. installs `<name>@<latest>` globally, even when it is already on that version, so a broken install is repaired;
  2. syncs the Skills from the **installed** package, not from the running one. Under `npx`, the running copy is a cache that npm may clear.
- It runs from anywhere: under `npx`, a global install, or a linked dev build.

### `update`

`effect: "write"`.

- It upgrades only an npm global install. The running `packageDir` must be `<prefix>/lib/node_modules/<name>`, or `<prefix>/node_modules/<name>` on Windows, as a real directory, not a symlink. Anything else is `NOT_GLOBAL_INSTALL` (usage), with the Setup Line as its hint. A linked dev build or an `npx` run is never overwritten.
- If the running version equals `latest`, or is newer, it changes nothing and says so in `data`. It never downgrades.
- Otherwise it installs `latest`, then syncs the Skills when `setup` left a record ([skills](../skills/spec.md)).

### Which npm

The npm beside the running Node: `<dirname(process.execPath)>/npm`, run as `process.execPath <npm-cli.js>`. It is never the first `npm` on `PATH`. The registry flag above goes to every npm call, so an Operator's `.npmrc` does not need the scope.

### Where the skill goes

| Target | What |
|---|---|
| `~/.agents/skills/<skill>` | a copy, made beside the target and swapped in once complete, replacing a recorded copy |
| `~/.claude/skills/<skill>` | a symlink to `../../.agents/skills/<skill>`, replacing a recorded copy or link |

- `~/.agents/skills/` is the harness-neutral home. Claude Code reads only `~/.claude/skills/`, so it gets a link.
- `links` defaults to `["~/.claude/skills"]` (`$CLAUDE_CONFIG_DIR/skills` when set) and is an option, so a CLI can add another harness's folder without a change here.
- If a symlink fails, as on Windows without developer mode, `setup` falls back to a copy.

### The seam

`globalSetup` takes `npm` and `home` options. Tests pass a fake `npm` runner, `(args) => Promise<{ stdout }>`, and a scratch `home`. The real runner spawns the npm above. Core keeps no `ctx.spawn` or `ctx.files`.

### Error Codes

Declared on both commands:

| Code | Exit Class | When |
|---|---|---|
| `NOT_GLOBAL_INSTALL` | usage | `update` run from something other than an npm global install; the hint is the Setup Line |
| `NPM_FAILED` | failure | npm exited non-zero, and `details` holds its argv and the last lines of its stderr; or it printed anything but one absolute path as the global prefix, and `details` holds its argv and stdout |
| `PACKAGE_NOT_FOUND` | failure | `npm view` of the package answered E404 (an E404 from `install`, as for a missing dependency, stays `NPM_FAILED`): the registry has no such package; `details` hold `package` and `registry` (null for npm's configured one); the hint says to check the name and registry or publish the package first |
| `SKILL_MISSING` | failure | the installed package has no `<skill>/SKILL.md`, so the skill already on the machine stays; the hint tells the author to list the skill folder in `package.json` `files` |
| `SKILL_CONFLICT` | failure | a copy or link path the sync would write exists and is not in the CLI's record; `details.path` names it; checked in `plan`, so nothing is installed |
| `WRITE_DENIED` | permission | `EACCES` or `EPERM` from any filesystem step, from the plan's checks to writing the prefix or the skill; the hint names `<path>` |

A registry that cannot be reached shows up as `NPM_FAILED`, with npm's own words in `details`. npm does not tell the cases apart reliably, so guessing `UNAVAILABLE` would mislead.

### Docs

- `docs/how-to/ship-a-cli.md` covers:
  - `files` listing the skill folder;
  - `publishConfig.registry`;
  - `globalSetup`;
  - the Setup Line in the README and the Skill, checked with `setupLineOf`.
- README "Guides" links it.
- ADR 0009 records the npm beside the running Node, the install-then-copy-from-installed order, and the `.agents` copy with a `.claude` link.

## Out of scope

- `doctor`. It comes when a consumer has something real to check.
- Ctrl-C during the npm install. npm rolls back on its own, and finishing the step on purpose is added only when a real install breaks.
- Installs by pnpm, yarn or bun. `update` refuses them as `NOT_GLOBAL_INSTALL`.
- Printing the upgrade steps from `CHANGELOG.md`.
- Publishing agentcli or any consumer. That is the Operator's call.
