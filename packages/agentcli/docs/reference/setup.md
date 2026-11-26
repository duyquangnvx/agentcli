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

- **`agentcli.skills`**: a list of Skill folders, each inside the package. Each folder holds a `SKILL.md` that is a regular file, not a symlink, because npm does not pack symlinks. Each folder must be shipped by `files`. No two folder names may match ignoring case.
- **`agentcli.docs`**: the CLI's [docs folder](create-cli.md#the-docs-folder), which `--version` names and the [Skill Header](#skillheaderof) sends agents to.
- **`agentcli.changelog`**: optional, the CLI's [changelog](create-cli.md#the-changelog), which `--version` and `update` name and the Skill Header lets agents read.
- **`publishConfig.registry`**: optional, the registry `setup` installs from. Without it, npm uses its configured registry. For a scoped package the Setup Line passes `--@scope:registry=<url>`, otherwise `--registry=<url>`.

## setup

`setup` is a `write` command with no input. It does three things:

1. It asks the registry for the latest version and installs it globally, using the npm that sits beside the running Node, so the CLI lands on the same `PATH` as that Node.
2. It copies each declared Skill of the installed version, as the package ships it, to `~/.agents/skills/<folder name>/`. It then links each copy into `$CLAUDE_CONFIG_DIR/skills`, or `~/.claude/skills` when `CLAUDE_CONFIG_DIR` is unset, or into the folders given in `links`.

   A links folder must lie outside `~/.agents/skills`. It is judged at the path the links are written to: the folder with its `..` and `.` applied as written, as the links are, then its nearest existing folder resolved through every symlink by the OS, with the rest of its path appended. So a folder reached through a symlink into a Skill's copy counts even when the part inside the copy does not exist yet. Before npm installs anything, a default links folder inside `~/.agents/skills`, or one whose path the OS cannot resolve because it goes through too many symlinks or a symlink loop or has a component longer than the file system allows, fails as `ENV_INVALID` (exit 2), and one whose path it may not search fails as `WRITE_DENIED`; each names `CLAUDE_CONFIG_DIR`, never its value. A folder from `links` inside `~/.agents/skills`, reached through too many symlinks or a loop, with a component too long, or the same folder as another, fails as `INTERNAL`. Before the install, `~/.agents/skills` and each links folder are also walked from the root with `lstat`, on the path as written, stopping at the first component that does not exist. A component that is a file, a symlink to a folder that does not exist, or a symlink loop, at or above the folder, fails as `SKILL_CONFLICT` with `details.path` naming it: move it aside or, for a dangling symlink, create the folder it points to or remove the link. The dangling symlink is never followed to create its target, as `mkdir -p` would refuse it. When that component is `CLAUDE_CONFIG_DIR` itself or a folder above it, which includes `~/.claude` when the variable is unset, the run fails as `ENV_INVALID` naming `CLAUDE_CONFIG_DIR`, never its value. `--dry-run` refuses the same way. Only errors met while resolving or walking the folder's path are refused before the install: a folder that resolves but cannot be read or written fails later, when the Skills are synced.
3. It records what it placed in `<config folder>/skills.json`. The next `setup` or `update` then replaces or removes only what it placed. A path it did not place fails as `SKILL_CONFLICT` and is left alone, unless it is the same Skill, which it adopts.

### Adopting a Skill installed earlier

An agentcli 0.1.x version of the same CLI, or another installer that uses the same layout, can leave a declared Skill in `~/.agents/skills/<name>` with no record. `setup` and `update` adopt it when its copy holds a UTF-8 `SKILL.md` whose YAML frontmatter has untagged string keys, plain or quoted, and one string `name` equal to the Skill's name, and each link path is missing, a link to that copy, or a folder whose `SKILL.md` has the same bytes as the copy's. They record the Skill, move the old copy to `<config folder>/skills-backup/<name>-<hash>/copy` and each folder they replace at a link path to `links/<n>` beside it, then place and link the new copy, and list the Skill under `skills.adopt` with that `backup` folder. A move across file systems copies, keeping modes, then removes the original. Anything else at those paths, a `skills-backup` that is a link or a file, or anything already at a backup target fails as `SKILL_CONFLICT`. `update` with no record syncs only when it has a Skill to adopt; otherwise it leaves the paths as they are and succeeds. A run stopped partway is finished by the next one, which refuses instead if anything other than the old copy or the new one stands at the copy path. When the version the next run installs no longer declares the Skill, nothing is finished: its copy is removed if it still matches `skills.json` and listed under `kept` otherwise, like any recorded copy of a dropped Skill.

After adoption, the other installer may overwrite the copy on its own next update. The CLI's next `setup`, or next `update` that installs a new version, puts its own copy back and lists the path as `overwritten`.

### What a run stopped partway leaves

A run killed while replacing or removing a Skill can leave a `.<name>-old-<uuid>` folder beside a path in `skills.json`. Every `setup` and `update` first, even when npm install then fails or the version is unchanged, puts the last modified `-old-` folder back at the path when nothing is there, and deletes the other `-old-` folders beside it. Only then are the Skills the new version declares read and judged, on the file system as it now is and before npm installs anything, so a refusal such as `SKILL_CONFLICT`, or `SKILL_INVALID` for a release that declares a Skill it cannot install, leaves the folders back at their paths and nothing installed. When the run syncs Skills, a folder put back is treated like any recorded copy: replaced and listed under `overwritten` if it changed and a declared Skill uses its path, listed under `kept` if it changed and no declared Skill does. An `update` whose installed version is the latest and matches `skills.json` syncs nothing, so a changed copy put back stays as it is and `overwritten` is empty. The output lists the folders under `skills.leftovers`, as `restore` and `delete`. `--dry-run` lists them without changing anything; when it finds any `-old-` folder to put back or delete it does not plan the Skills, since putting one back or deleting one can change what a link resolves to: it prints `skills.deferred: true` and leaves `add`, `adopt`, `replace`, `remove`, `kept` and `overwritten` empty, and the real run's output lists the Skill changes it made. Nor does it read the Skills the new version declares, on the registry or in the running package as the Setup Line runs it, so it succeeds where the real run fails `SKILL_CONFLICT` or `SKILL_INVALID`. With no `-old-` folder, `deferred` is `false` and the dry run plans as usual. Folders beside a path not in `skills.json` are left alone, and a `.<name>-new-<uuid>` folder is deleted only when a sync places or removes that path. Output and `--dry-run` leave `-new-` folders out: they hold only what a sync staged, never a person's files, while an `-old-` folder may hold a changed copy.

## update

`update` does what `setup` does, but only from a global npm install of the CLI. Anywhere else it fails as `NOT_GLOBAL_INSTALL`, with the Setup Line as its hint. When the running version is already the latest and the Skills match it, `update` changes nothing beyond [clearing what a stopped run left](#what-a-run-stopped-partway-leaves) and prints `upToDate: true`. To check for a new version without installing it, run `update --dry-run`: it reads the registry and prints `latest`, `upToDate` and the Skill changes an update would make.

`update` also prints `changelog`: the absolute path of the [changelog](create-cli.md#the-changelog) the version now installed declares, or `null` when it declares none. An agent reads it to see what changed since `from`. `update --dry-run` prints `changelog: null`, since nothing new is on disk.

## Options

- **`registry`**: install from this registry instead of `publishConfig.registry`.
- **`links`**: the folders that get a link to each Skill's copy, each absolute or starting with `~/`. This replaces the default Claude Code folder. Any other path makes `globalSetup` throw.

## Other exports

- **`setupLineOf(packageDir, { registry? })`** returns the Setup Line for the package at `packageDir`, such as `npx -y notes@latest setup`. Test that your README shows it.
- **`skillHeaderOf(packageDir, { bin?, start?, registry? })`** returns the [Skill Header](#skillheaderof) as `{ frontmatter, body }`.
- **`skillIssues(packageDir)`** returns what is wrong with the Skills the package declares, as one sentence each. It is empty when nothing is wrong, and `setup` refuses to run otherwise. Assert it is empty in a test.
- **`declaredSkillIssues(paths)`** and **`skillFileProblem(skill, kind)`** are the parts of `skillIssues` that need no filesystem, for tools that read a git tree.
- **`npm`** is the Resource that runs npm. In tests, `replace(npm, fakeRun)`, where `fakeRun(args)` resolves to `{ code, stdout, stderr }`.

## skillHeaderOf

`skillHeaderOf(packageDir, options)` returns the Skill Header for the package at `packageDir`: the part of a Skill that asks the installed CLI for its docs folder each time the Skill loads.

- **`frontmatter`** is the `allowed-tools` line for the Skill's frontmatter. It lets Claude Code run `<bin> --version` and read the docs under any `node_modules/<name>/` without a prompt, and the changelog too when the package declares one.
- **`body`** goes below the Skill's title. It opens with `` !`<bin> --version 2>&1 || echo "<bin>: not installed"` ``, which Claude Code replaces with its output when the Skill loads. It then tells the agent to read the `docs` folder that output names, starting at `start`, before any other command; to run `<bin> --version` itself when the line shows unrun; and, when the CLI is missing, to run the Setup Line, to ask the user to type it with `!` when a sandbox refuses it, and under nvm to ask which Node their terminal runs. When the package declares a changelog, it ends by telling the agent to read the file the `changelog` field names when asked what is new, or after `update`.

Options:

- **`bin`**: the bin the header calls. Required when `package.json` `bin` names several, and otherwise it must name one of them. A `bin` given as a path is named after the package, without its scope.
- **`start`**: the file in the docs folder the agent reads first, `README.md` by default.
- **`registry`**: as in `setupLineOf`.

It throws on a package with no `bin`, an unknown `bin` name, or no `agentcli.docs`. `setup` installs a Skill whether or not it holds the header, so paste it into `SKILL.md` and assert it in a test, as [Ship a CLI](../guides/ship-a-cli.md#test-it-before-publishing) shows.

The Error Codes of `setup` and `update` are in the [Contract](contract.md#error-codes).
