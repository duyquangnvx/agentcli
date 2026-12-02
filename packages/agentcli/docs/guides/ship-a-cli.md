---
title: Ship a CLI
description: Package a CLI with its bin, Skill and docs, publish it to npm, and give users one command that installs it.
type: how-to
version: 0.3.x
prerequisites: [index]
related: [reference/setup, reference/create-cli, reference/testkit]
---

# Ship a CLI

This guide turns a working CLI into an npm package that installs with one command: `npx -y notes@latest setup`. That command, the Setup Line, installs the CLI globally and places its Skill where coding agents load it, so the next agent session knows the CLI exists. It assumes the [setup](../index.md#install) and a CLI built as in [A first CLI](../index.md#a-first-cli).

## Lay out the package

```txt
notes/
├── package.json
├── tsdown.config.ts
├── src/
│   ├── cli.ts          # createCli, imported by tests
│   ├── notes.ts        # the bin: await cli.main()
│   └── commands.ts
├── skills/notes/SKILL.md  # the description and the Skill Header
├── docs/
│   ├── README.md       # the workflows, read first
│   └── store.md        # reference callers can read
├── CHANGELOG.md        # what changed in each version
└── test/
```

## Add setup and update

```ts
// src/cli.ts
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

`src/notes.ts`, whose shebang must be the file's first line:

```ts
#!/usr/bin/env node
import { cli } from "./cli.ts";

await cli.main();
```

`packageDir` is the package root. From `src/cli.ts`, and from the bundled `dist/notes.mjs`, that is one folder up. `createCli` reads `version`, `agentcli.docs` and `agentcli.changelog` from the `package.json` there.

## Build

Node does not strip types from `.ts` files inside `node_modules`, so the published bin must be JavaScript. Bundle it with [tsdown](https://tsdown.dev), installed as a dev dependency, into one file with agentcli, zod and the CLI's own modules inlined:

```ts
// tsdown.config.ts
import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { notes: "src/notes.ts" },
  format: "esm",
  platform: "node",
});
```

`npx tsdown` writes `dist/notes.mjs`, keeps its shebang and marks it executable. Code only some commands need, such as the YAML parser `setup` loads to read a Skill, lands in a chunk beside it that loads when used.

Bundle rather than compile file by file with `tsc`: every module Node opens at startup costs a file read, and on a machine whose antivirus scans each file on open that is tens of milliseconds or more per file. A `tsc` build of a small CLI loads about 110 modules for `--version`, mostly from zod; the bundle loads 2. tsdown does not type-check, so keep running `tsc --noEmit` in your checks.

## Write the docs

The docs folder holds what an agent needs beyond `--help`: the workflows, the rules the commands do not show, and what to do on each error. Its `README.md` is the file the Skill sends an agent to first. Keep flags out of it, because `--help` already has them.

```md
# notes

`notes` stores notes in the file `NOTES_FILE` names. `notes update` upgrades the CLI and its Skill.

- Run `notes --help` and `notes <command> --help` for flags and examples. Don't guess a flag.
- Piped, every command prints JSON on stdout. A failure ends stderr with a JSON Error Line whose `hint` says what to do next.
- Before removing a note, run `notes remove <id> --dry-run`, check the note it names, then run the `dryRun.command` it hands back.

[store.md](store.md) describes the store file.
```

## Write the Skill

A Skill tells an agent when to use the CLI and points it at the docs of the version installed. It holds the description, which you write, and the Skill Header, which [`skillHeaderOf`](../reference/setup.md#skillheaderof) returns. Print it once from the package root, on a Node that runs TypeScript files (22.18, or 23.6 and later):

```sh
node --input-type=module -e 'import { skillHeaderOf } from "@duyquangnvx/agentcli/setup"; import { cli } from "./src/cli.ts"; const h = skillHeaderOf(cli); console.log(h.frontmatter + "\n\n" + h.body)'
```

Put `frontmatter` in the Skill's frontmatter and `body` below its title:

```md
---
name: notes
description: "Keep short notes in a JSON file with the `notes` CLI: add a note, list notes, remove one. Use whenever the user asks to jot down, recall or delete a note."
allowed-tools: Bash(notes --version) Read(//**/node_modules/notes/docs/**) Read(//**/node_modules/notes/CHANGELOG.md)
---

# notes

!`notes --version 2>&1 || echo "notes: not installed"`

Before any other `notes` command, read the folder the `docs` field above names, starting with its `README.md`: ...
```

When the Skill loads, Claude Code runs the `!` line, so the agent sees the installed version and its docs folder, or that the CLI is missing along with the Setup Line. Write more below the header only for a rule the agent must see before it reads the docs. A CLI that ships several Skills passes `start` to name each one's first docs file.

## Declare it in package.json

```json
{
  "name": "notes",
  "version": "1.0.0",
  "type": "module",
  "bin": { "notes": "./dist/notes.mjs" },
  "files": ["dist", "skills", "docs", "CHANGELOG.md"],
  "agentcli": { "skills": ["skills/notes"], "docs": "docs", "changelog": "CHANGELOG.md" },
  "engines": { "node": ">=22" },
  "scripts": { "prepack": "tsdown" },
  "devDependencies": { "@duyquangnvx/agentcli": "^0.3.0", "tsdown": "^0.23.7", "zod": "^4.0.0" }
}
```

npm ships `README.md` whatever `files` says, but not `CHANGELOG.md` unless `files` names it. `agentcli.changelog` lets `--version`, `update` and the Skill Header name it, so an agent reads the changelog of the version installed; its rules are in the [createCli reference](../reference/create-cli.md#the-changelog). The rules for `agentcli.skills`, and for `publishConfig.registry` when the package publishes to a registry other than npm's default, are in the [setup reference](../reference/setup.md#what-packagejson-declares). agentcli and `zod` are dev dependencies because the bundle inlines them: an install of the CLI then fetches nothing else. `zod` is listed because it is a peer dependency of agentcli. A package that cannot be inlined, such as a native addon or one that reads its own files at runtime, goes in `dependencies`, which tsdown leaves out of the bundle for npm to install.

## Test it before publishing

```ts
// test/ship.test.ts
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { setupLineOf, skillHeaderOf, skillIssues } from "@duyquangnvx/agentcli/setup";
import { expect, test } from "vitest";

import { cli } from "../src/cli.ts";

const packageDir = fileURLToPath(new URL("..", import.meta.url));

test("the declared Skill can be installed", () => {
  expect(skillIssues(packageDir)).toEqual([]);
});

test("the README gives the Setup Line", async () => {
  const line = setupLineOf(cli);
  expect(line).toBe("npx -y notes@latest setup");
  expect(await readFile(new URL("../README.md", import.meta.url), "utf8")).toContain(line);
});

test("the Skill holds the Skill Header of this agentcli", async () => {
  const { frontmatter, body } = skillHeaderOf(cli);
  const skill = await readFile(new URL("../skills/notes/SKILL.md", import.meta.url), "utf8");
  expect(skill).toContain(`\n${frontmatter}\n---\n`);
  expect(skill).toContain(body);
});
```

The header test fails when an agentcli upgrade changes the header, which tells you to paste the new one.

`npm pack --dry-run` lists what will ship. Check that it includes `dist/notes.mjs`, `skills/notes/SKILL.md`, `docs/README.md` and `CHANGELOG.md`. Add [`checkConformance`](../reference/testkit.md) for the CLI's own commands, with `skip: ["setup", "update"]`.

## Publish and install

Publishing makes the version public and permanent, so do it only when the Operator asks.

```sh
npm publish
```

From then on, on any machine with Node 22 or later:

```sh
$ npx -y notes@latest setup | cat
{"package":"notes","from":"1.0.0","latest":"1.0.0","prefix":"/usr/local","registry":null,"skills":{...}}
$ notes --version | cat
{"version":"1.0.0","docs":"/usr/local/lib/node_modules/notes/docs","changelog":"/usr/local/lib/node_modules/notes/CHANGELOG.md"}
```

The Skill is now in `~/.agents/skills/notes/`, linked from `~/.claude/skills/notes`. After each later release, `notes update` upgrades the CLI, syncs its Skill and prints the new version's `changelog`.
