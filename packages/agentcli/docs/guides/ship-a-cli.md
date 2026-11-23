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
├── tsconfig.build.json
├── src/
│   ├── cli.ts          # createCli, imported by tests
│   ├── notes.ts        # the bin: await cli.main()
│   └── commands.ts
├── skills/notes/SKILL.md
├── docs/store.md       # reference callers can read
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

`packageDir` is the package root. From `src/cli.ts`, and from `dist/cli.js` once built, that is one folder up. `createCli` reads `version` and `agentcli.docs` from the `package.json` there.

## Build

Node does not strip types from `.ts` files inside `node_modules`, so the published bin must be JavaScript. Install `typescript` 5.7 or later and `@types/node` as dev dependencies. `tsc` can then rewrite the `.ts` imports as it compiles:

```json
// tsconfig.build.json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "rootDir": "src",
    "outDir": "dist",
    "rewriteRelativeImportExtensions": true,
    "skipLibCheck": true,
    "types": ["node"]
  },
  "include": ["src"]
}
```

`npx tsc -p tsconfig.build.json` writes `dist/cli.js` and `dist/notes.js`.

## Write the Skill

A Skill tells an agent that the CLI is on the machine and when to use it. Then it gives the workflows and rules that the commands' help does not show. Keep flags out of it, because `--help` already has them.

```md
---
name: notes
description: "Keep short notes in a JSON file with the `notes` CLI: add a note, list notes, remove one. Use whenever the user asks to jot down, recall or delete a note."
---

# notes

`notes` stores notes in the file `NOTES_FILE` names. When `notes` is not installed, `npx -y notes@latest setup` installs it and this Skill; `notes update` upgrades both.

- Run `notes --help` and `notes <command> --help` for flags and examples. Don't guess a flag.
- Piped, every command prints JSON on stdout. A failure ends stderr with a JSON Error Line whose `hint` says what to do next.
- Before removing a note, run `notes remove <id> --dry-run`, check the note it names, then run the `dryRun.command` it hands back.

[docs/store.md](docs/store.md) describes the store file.
```

`setup` links the package's docs folder into the installed Skill as `docs/`, so `docs/store.md` resolves there.

## Declare it in package.json

```json
{
  "name": "notes",
  "version": "1.0.0",
  "type": "module",
  "bin": { "notes": "./dist/notes.js" },
  "files": ["dist", "skills", "docs"],
  "agentcli": { "skills": ["skills/notes"], "docs": "docs" },
  "engines": { "node": ">=22" },
  "scripts": { "prepack": "tsc -p tsconfig.build.json" },
  "dependencies": { "@duyquangnvx/agentcli": "^0.3.0", "zod": "^4.0.0" }
}
```

The rules for `agentcli.skills`, and for `publishConfig.registry` when the package publishes to a registry other than npm's default, are in the [setup reference](../reference/setup.md#what-packagejson-declares). `zod` is a dependency of the CLI because it is a peer dependency of agentcli.

## Test it before publishing

```ts
// test/ship.test.ts
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { setupLineOf, skillIssues } from "@duyquangnvx/agentcli/setup";
import { expect, test } from "vitest";

const packageDir = fileURLToPath(new URL("..", import.meta.url));

test("the declared Skill can be installed", () => {
  expect(skillIssues(packageDir)).toEqual([]);
});

test("the README and the Skill give the Setup Line", async () => {
  const line = setupLineOf(packageDir);
  expect(line).toBe("npx -y notes@latest setup");
  for (const file of ["README.md", "skills/notes/SKILL.md"]) {
    expect(await readFile(new URL(`../${file}`, import.meta.url), "utf8")).toContain(line);
  }
});
```

`npm pack --dry-run` lists what will ship. Check that it includes `dist/notes.js`, `skills/notes/SKILL.md` and `docs/`. Add [`checkConformance`](../reference/testkit.md) for the CLI's own commands, with `skip: ["setup", "update"]`.

## Publish and install

Publishing makes the version public and permanent, so do it only when the Operator asks.

```sh
npm publish
```

From then on, on any machine with Node 22 or later:

```sh
$ npx -y notes@latest setup | cat
{"package":"notes","from":"1.0.0","latest":"1.0.0","prefix":"/usr/local","registry":null,"skills":{...}}
$ notes --version
1.0.0
```

The Skill is now in `~/.agents/skills/notes/`, linked from `~/.claude/skills/notes`. After each later release, `notes update` upgrades the CLI and syncs its Skill.
