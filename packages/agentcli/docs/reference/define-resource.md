---
title: defineResource
description: Share a client, connection or lock between commands, created once per call and always released, and replace it with a fake in tests.
type: reference
version: 0.3.x
prerequisites: [index]
related: [define-command, create-cli, test-a-cli]
---

# defineResource

`defineResource({ env, input, requiredOn, requires, errors, uses, create, dispose })` defines a value that commands share and must release, such as a database client or an API client. A command lists the Resources it needs in `uses`, and each one appears on `ctx` under its key, typed from what `create` returns. This page assumes the [setup](../index.md#install).

```ts
// db.ts
import { DatabaseSync } from "node:sqlite";
import { defineCommand, defineResource } from "@duyquangnvx/agentcli";
import { z } from "zod";

export interface NotesDb {
  count(): number;
}

export const db = defineResource({
  env: z.object({ NOTES_DB: z.string().describe("Path to the SQLite database") }),
  create: (ctx): { notes: NotesDb; close(): void } => {
    ctx.log(`opening ${ctx.env.NOTES_DB}`);
    const database = new DatabaseSync(ctx.env.NOTES_DB);
    database.exec("CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)");
    const counted = database.prepare("SELECT count(*) AS count FROM notes");
    return {
      notes: { count: () => Number(counted.get()?.count) },
      close: () => database.close(),
    };
  },
  dispose: (value) => value.close(),
});

export const count = defineCommand({
  description: "Count the notes.",
  input: z.object({}),
  output: z.object({ count: z.number() }),
  uses: { db },
  run: (_input, ctx) => ({ count: ctx.db.notes.count() }),
});
```

`NOTES_DB=/tmp/notes.db acme count` prints `{"count":0}`. stderr shows `opening /tmp/notes.db` before it. Without `NOTES_DB` the call fails as `MISSING_ENV` before `create` runs. `count` does not declare `NOTES_DB` itself.

## Lifecycle

1. The framework checks the environment of the command and of every Resource it reaches.
2. It runs `create` once per call for each Resource the command uses, directly or through other Resources. Each runs after the Resources it uses, and a Resource used twice is still created once. All of this happens before `plan` or `run`.
3. The command runs.
4. Once the call ends, however it ends (success, failure, a throw or a signal), the framework disposes its Resources within one shared 2 s grace, in reverse order: a resource another uses is disposed once its user's `dispose` ends, and the others at the same time. A Resource whose `create` was still running joins once it finishes; the wait for a `create` never goes past the 2 s, and one of a Resource with no `dispose` is not waited for unless a Resource it uses has a `dispose`. When the 2 s run out, a `dispose` still running has its `signal` aborted, one not started yet is skipped, and each is logged to stderr. The one exception is a Resource whose `create` finishes after the 2 s: it is still disposed then, after the call has ended and its logs are dropped, while the Resources it uses stay logged as not disposed. A `dispose` that throws is logged too, and neither changes the call's outcome.

A Resource that throws in `create` fails the call. Resources created before it are still disposed. To fail with a declared code, `throw ctx.fail(code, message)`; `ctx.commandLine(command, input)` renders a call for its hint as on a command's ctx.

## What a Resource declares

- **`env`**: the variables `create` reads. They join the `env` of every command that uses the Resource, including through other Resources. So `MISSING_ENV`, `ctx.env`, help and `--schema` all cover them.
- **`input`**: input fields `create` reads, a Zod object. They join the input of every command that uses the Resource as flags, so help, `--schema`, `--input`, a dry run's call and `next` cover them, but the command's own `run`, `plan` and `apply` never see them. A rule across fields, from `.refine()`, `.superRefine()` or `.check()` on the object, runs on every call of those commands and fails `INVALID_INPUT` with its message; it is given the call's whole input, the command's own fields and other Resources' beside the Resource's. A field the command's own input or another Resource also declares is a `createCli` issue. `auth` declares `--account` this way on a CLI that signs in as several Accounts.
- **`requiredOn`**: the effects on which an `input` field is required, by field, such as `requiredOn: { server: ["write", "destructive"] }`. On a command with one of those effects, directly or through another Resource, help prints the field as `required` and `--schema` lists it under the input's `required`. The field stays optional in the input check, so a call without it still reaches `create`, whose error can name what the caller could have given, such as the signed-in Accounts; `create` checks it, with `ctx.effect`, and a dry run fails the same way. A field in `requiredOn` whose schema is not optional is a `createCli` issue. See [ADR 0043](../../../../docs/adr/0043-a-resource-field-is-required-by-effect.md).
- **`requires`**: what a command that uses the Resource may ask of it, a Zod object whose fields are each a string or an array of strings. The Resource then has `requiring(value)`, which a command lists in its own `requires`, such as `requires: [auth.requiring({ scope: ["repo"] })]`. A command states at most one Requirement per Resource it uses, directly or through another Resource, and a Resource in between states none. Help shows each field under the command's description as `Needs <field>: <values joined by spaces>`, and `--schema` publishes the fields of all of them as the command's `requires`. A Requirement on a Resource the command does not use, a second one on a Resource, one the schema refuses, one whose field is not a string or an array of strings, and two Resources' Requirements naming the same field are `createCli` issues. See [ADR 0035](../../../../docs/adr/0035-a-command-states-a-requirement-on-a-resource.md).
- **`errors`**: Error Codes the Resource fails with. They join every command that uses it, so the command's `ctx.fail` can throw them too, and `--schema` publishes them on the command.
- **`uses`**: other Resources that `create` needs, put on its `ctx` under their keys.
- **`create(ctx)`**: returns the value, or a promise of it. Its `ctx` has `env`, `log`, `fetch`, `signal`, `clock`, `cli` and `fail`, as described in [the ctx](define-command.md#the-ctx). It also has `input`, the parsed values of the fields the Resource declares in `input`, `effect`, the `read`, `write` or `destructive` of the command the call runs, `requires`, the Requirement the command states on this Resource, parsed by its `requires`, or `undefined` when it states none, and `envFrom(name)`, which says where one of the variables the Resource declares in `env` comes from: `{ from: "environment", matchesFile }` when the process environment sets it, `matchesFile` true when the env file holds the same value, `{ from: "env-file", path }` when only the env file does, or `undefined` when neither does. Any other name throws. Under `cli.run` without `envFile`, every set variable is from the environment with `matchesFile: false`. While a command's `plan` runs, its `fetch` may only read.
- **`dispose(value, ctx)`**: optional. Its `ctx` has `log` and a `signal` that aborts when the disposes' shared 2 s grace runs out.

A `uses` key cannot be the name of a field the Context already has: `env`, `log`, `fetch`, `openFile`, `saveFile`, `signal`, `fail`, `cli`, `page`, `resume`, `again` or `clock`. A Resource that is `undefined` at `createCli` time, which usually means a circular import, is reported.

## Replace in tests

`replace(resource, fake)` swaps a Resource for a value in `cli.run`. `fake` is type-checked against what `create` returns. A replaced Resource, and any Resource that only it uses, is neither created nor disposed, and none of their variables are required.

```ts
import { replace } from "@duyquangnvx/agentcli";
import { cli } from "./cli.ts";
import { db } from "./db.ts";

const result = await cli.run(["count"], {
  resources: [replace(db, { notes: { count: () => 7 }, close: () => {} })],
});
// result.exitCode is 0 and result.data is { count: 7 }; NOTES_DB was not needed.
```

Have `create` return a small interface of your own, as `db` does above, rather than the raw client. Then a fake is a plain object, with no cast.
