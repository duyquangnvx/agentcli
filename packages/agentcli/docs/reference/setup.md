---
title: setup
description: Give a CLI setup and update commands that install it globally with npm and place its Skills where agents find them.
type: reference
version: 0.3.x
prerequisites: [index]
related: [ship-a-cli, create-cli, contract]
---

# setup

`globalSetup(options)` from `@duyquangnvx/agentcli/setup` returns two commands, `setup` and `update`, for a CLI that npm installs globally. `setup` installs the latest version and copies the Skills the package declares to where agents load them. It is what the **Setup Line**, `npx -y <name>@latest setup`, runs on a machine where nothing is installed yet. [Ship a CLI](../guides/ship-a-cli.md) walks through the whole release, and this page assumes the [setup](../index.md#install).

```ts
// src/cli.ts, built to dist/cli.js
import { fileURLToPath } from "node:url";
import { createCli } from "@duyquangnvx/agentcli";
import { globalSetup } from "@duyquangnvx/agentcli/setup";
import { add, list } from "./commands.ts";

const { setup, update } = globalSetup();

export const cli = createCli({
  name: "notes",
  packageDir: fileURLToPath(new URL("..", import.meta.url)),
  commands: { add, list, setup, update },
});
```

`createCli` must get `packageDir`, because both commands read the running package's `package.json`. With `version` instead, they fail as `INTERNAL` with a message saying so.

## What package.json declares

```json
{
  "name": "notes",
  "version": "1.0.0",
  "type": "module",
  "bin": { "notes": "./dist/notes.js" },
  "files": ["dist", "skills", "docs"],
  "agentcli": { "skills": ["skills/notes"], "docs": "docs" }
}
```

`bin` must point at JavaScript. Node does not strip types from `.ts` files inside `node_modules`, so a global install of a `.ts` bin fails. [Ship a CLI](../guides/ship-a-cli.md#build) shows the build.

- **`agentcli.skills`**: a list of Skill folders, each inside the package. Each folder holds a `SKILL.md` that is a regular file, not a symlink, because npm does not pack symlinks. Each folder must be shipped by `files`. No two folder names may match ignoring case, and a Skill folder must not hold its own `docs/`.
- **`agentcli.docs`**: the CLI's [docs folder](create-cli.md#the-docs-folder). `setup` links it into each installed Skill as `docs/`, so a Skill can link `docs/<file>.md`.
- **`publishConfig.registry`**: optional, the registry `setup` installs from. Without it, npm uses its configured registry. For a scoped package the Setup Line passes `--@scope:registry=<url>`, otherwise `--registry=<url>`.

## setup

`setup` is a `write` command with no input. It does three things:

1. It asks the registry for the latest version and installs it globally, using the npm that sits beside the running Node, so the CLI lands on the same `PATH` as that Node.
2. It copies each declared Skill of the installed version to `~/.agents/skills/<folder name>/`, with the docs folder linked inside it. It then links each copy into `$CLAUDE_CONFIG_DIR/skills`, or `~/.claude/skills` when `CLAUDE_CONFIG_DIR` is unset, or into the folders given in `links`.
3. It records what it placed in `<config folder>/skills.json`. The next `setup` or `update` then replaces or removes only what it placed. A path it did not place fails as `SKILL_CONFLICT` and is left alone.

It prints `{ package, from, latest, prefix, registry, skills }`, where `skills` lists the Skills it added, replaced, removed and kept. `setup --dry-run` prints the same plan without installing anything.

## update

`update` does what `setup` does, but only from a global npm install of the CLI. Anywhere else it fails as `NOT_GLOBAL_INSTALL`, with the Setup Line as its hint. When the running version is already the latest and the Skills match it, `update` changes nothing and prints `upToDate: true`. To check for a new version without installing it, run `update --dry-run`: it reads the registry and prints `latest`, `upToDate` and the Skill changes an update would make.

## Options

- **`registry`**: install from this registry instead of `publishConfig.registry`.
- **`links`**: the folders that get a link to each Skill's copy, each absolute or starting with `~/`. This replaces the default Claude Code folder. Any other path makes `globalSetup` throw.

## Other exports

- **`setupLineOf(packageDir, { registry? })`** returns the Setup Line for the package at `packageDir`, such as `npx -y notes@latest setup`. Test that your README and Skill show it.
- **`skillIssues(packageDir)`** returns what is wrong with the Skills the package declares, as one sentence each. It is empty when nothing is wrong, and `setup` refuses to run otherwise. Assert it is empty in a test.
- **`declaredSkillIssues(paths)`** and **`skillFileProblem(skill, kind)`** are the parts of `skillIssues` that need no filesystem, for tools that read a git tree.
- **`npm`** is the Resource that runs npm. In tests, `replace(npm, fakeRun)`, where `fakeRun(args)` resolves to `{ code, stdout, stderr }`.

The Error Codes of `setup` and `update` are in the [Contract](contract.md#error-codes).
