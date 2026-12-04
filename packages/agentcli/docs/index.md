---
title: agentcli
description: Install agentcli, build a CLI that agents call, and find the page for each task.
type: tutorial
version: 0.3.x
related: [reference/define-command, reference/create-cli, reference/contract]
---

# agentcli

`@duyquangnvx/agentcli` is a TypeScript framework for command-line tools whose callers are AI agents. You define each command with a zod input schema and a `run` (or `plan` and `apply`). The framework then parses the command line, checks the input, prints the data as JSON, writes errors as one JSON line with an exit code, and generates `--help` and `--schema`.

This version may differ from what you remember. The pages here and the doc comments in `dist/*.d.mts` describe the version that is installed.

## Install

```sh
npm install @duyquangnvx/agentcli zod@^4
```

- Node 22 or later. The package is ESM only, so the project needs `"type": "module"`.
- `zod` 4 is a peer dependency. Use `import { z } from "zod"`.
- TypeScript resolves the types with `"moduleResolution": "NodeNext"` or `"Bundler"`.
- The snippets run `.ts` files directly with `tsx` (`npx tsx notes.ts`). Node 23.6 and later can also run them with `node`. If you compile with `tsc` instead, change the `./cli.ts` imports to `./cli.js`.

## A first CLI

Use two files. `cli.ts` builds the CLI and exports it so tests can import it. `notes.ts` is the bin, which runs it against the real process. If a test imported the bin, `main()` would read the test runner's `process.argv` and exit the process.

```ts
// cli.ts
import { readFile, writeFile } from "node:fs/promises";
import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const Note = z.object({ id: z.number(), text: z.string() });
type Note = z.infer<typeof Note>;

const storeEnv = z.object({
  NOTES_FILE: z.string().describe("Path to the JSON file that holds the notes"),
});

async function load(path: string): Promise<Note[]> {
  try {
    return z.array(Note).parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

const add = defineCommand({
  description: "Add a note and return it with its new id.",
  input: z.object({ text: z.string().min(1).describe("The note's text") }),
  output: Note,
  positionals: ["text"],
  env: storeEnv,
  effect: "write",
  examples: [{ input: { text: "buy milk" } }],
  plan: async ({ text }, ctx) => {
    const notes = await load(ctx.env.NOTES_FILE);
    return { add: { id: Math.max(0, ...notes.map((n) => n.id)) + 1, text } };
  },
  apply: async ({ add: note }, ctx) => {
    const notes = await load(ctx.env.NOTES_FILE);
    await writeFile(ctx.env.NOTES_FILE, JSON.stringify([...notes, note]));
    return note;
  },
});

const list = defineCommand({
  description: "List every note.",
  input: z.object({}),
  output: z.array(Note),
  env: storeEnv,
  run: (_input, ctx) => load(ctx.env.NOTES_FILE),
});

export const cli = createCli({ name: "notes", version: "0.1.0", commands: { add, list } });
```

```ts
// notes.ts
import { cli } from "./cli.ts";

await cli.main();
```

Run it piped, the way an agent calls it:

```sh
$ NOTES_FILE=/tmp/notes.json npx tsx notes.ts add "buy milk" | cat
{"id":1,"text":"buy milk"}
$ NOTES_FILE=/tmp/notes.json npx tsx notes.ts list | cat
[{"id":1,"text":"buy milk"}]
$ npx tsx notes.ts list --json; echo "exit $?"
{"error":{"code":"MISSING_ENV","message":"Missing environment variable: NOTES_FILE.",...,"retryable":false}}
exit 2
```

The last call fails because `NOTES_FILE` is unset: it prints nothing on stdout, its last stderr line is the Error Line, and it exits 2, the usage Exit Class. `--json` asks for JSON on a terminal, which is what a pipe gets anyway. On a terminal the same calls print readable text instead of JSON. `npx tsx notes.ts --help` and `npx tsx notes.ts --schema` describe every command.

`add` is a `write` command, so it has `plan` and `apply` in place of `run`: `notes add "x" --dry-run` prints what `plan` returned and writes nothing. [defineCommand](reference/define-command.md) explains the three effects.

To install the CLI as a command on `PATH`, see [Ship a CLI](guides/ship-a-cli.md).

## Pages

Pick the page for the task. Each one assumes the setup above.

| Page | Read it to |
|---|---|
| [defineCommand](reference/define-command.md) | Define a command: input and flags, `read`, `write` and `destructive` effects, `--dry-run` and `--confirm`, List Commands with cursors, Job Commands that wait on a server, `env`, `errors`, `ctx.fail` and `ctx.commandLine`, `ctx.fetch`, and everything else on `ctx`. |
| [createCli](reference/create-cli.md) | Assemble commands into a CLI, read the version and docs folder from `package.json`, run calls in-process with `cli.run`, record every run with `onRunEnd`, and use the env file and `configDir`. |
| [defineResource](reference/define-resource.md) | Share a client, connection or lock between commands, created once per call and always disposed, and swap it for a fake in tests. |
| [Contract](reference/contract.md) | Know what a caller sees: stdout and stderr, the last JSON line, exit codes, global flags, how a command line parses, and every Error Code the framework and the subpaths use. |
| [auth](reference/auth.md) | Sign in to an OAuth API with the device flow (`@duyquangnvx/agentcli/auth`) and send its token from commands. |
| [http](reference/http.md) | Call a JSON HTTP API from commands with an API Client that signs each request, keeps paths on the API and fails with declared Error Codes (`@duyquangnvx/agentcli/http`). |
| [setup](reference/setup.md) | Give a CLI `setup` and `update` commands that install it globally with its Skills (`@duyquangnvx/agentcli/setup`). |
| [testkit](reference/testkit.md) | Check a built CLI against the Contract with `checkConformance`, check a CLI installed from its tarball with `checkInstall`, and sign in through a Loopback Grant's `login` in a test with `signIn` (`@duyquangnvx/agentcli/testkit`). |
| [Ship a CLI](guides/ship-a-cli.md) | Package a CLI with its bin, Skill and docs, publish it, and give users one command that installs it. |
| [Test a CLI](guides/test-a-cli.md) | Test commands in-process with a faked API, resources and clock, then check conformance. |

## Words

These pages use the terms from the package's glossary. A **Command** is one operation, and the **Command Tree** nests commands into groups. A **Command Line** is what a caller types. An **Error Code** is published together with its **Exit Class**. The **Framework Line** is the last JSON line on stderr; an **Error Line** is one kind of it. A **Target** is what a write changes. A **Resource** is a shared value that must be released. A **List Command** returns pages, and a **Job Command** waits on work that keeps running outside the call. The **Operator** is the person who installs and signs in, as opposed to the agent that calls the CLI.
