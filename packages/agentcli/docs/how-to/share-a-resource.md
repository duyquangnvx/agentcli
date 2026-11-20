# Share a resource between commands

A database connection, an API client or a lock that several commands need, and that must be closed, is a Resource. Define it once with `defineResource`, and list it in `uses` on each command that needs it: the framework creates it once per call before the command runs, puts it on `ctx`, and disposes it after, however the call ends. See [ADR 0011](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0011-resources-declared-per-command.md).

## Define a resource

```ts
import { defineResource } from "@duyquangnvx/agentcli";
import { z } from "zod";

interface Db {
  query(sql: string, params: readonly unknown[]): Promise<Record<string, unknown>[]>;
  close(): Promise<void>;
}

declare function connect(url: string, signal: AbortSignal): Promise<Db>;

export const db = defineResource({
  env: z.object({ DB_URL: z.string().describe("Postgres connection URL") }),
  errors: {
    DB_UNREACHABLE: { exit: "retryable", description: "The database did not accept a connection." },
  },
  async create(ctx) {
    try {
      return await connect(ctx.env.DB_URL, ctx.signal);
    } catch (error) {
      throw ctx.fail("DB_UNREACHABLE", "Could not connect to the database.", {
        hint: "Check DB_URL and that the database is up, then re-run.",
        cause: error,
      });
    }
  },
  async dispose(conn) {
    await conn.close();
  },
});
```

- **`create(ctx)`** returns the value, or a promise of it. Its `ctx` has the resource's own `env`, parsed, `log`, `fetch`, `signal`, `clock`, `cli`, the CLI's name, version and folders as on a command's Context, and `fail` typed by the resource's own `errors`.
- **`ctx.fail`'s `run`** names a command that helps, by its definition, as a command's `ctx.fail` does: `ctx.fail("AUTH_REQUIRED", "Not signed in.", { run: { command: login, input: {} } })` puts `Run: acme auth login` in the hint, with the path the command has in the tree that uses the resource. A command the tree does not hold fails the call as `INTERNAL`.
- **`ctx.clock`** is `{ now(), sleep(ms, signal) }`, `now()` in milliseconds since the Unix epoch: the clock `cli.run` was given, else the system clock. Read expiry and time waits with it, so a test passing a fake clock runs them at once.
- **`env` and `errors` join every command that uses the resource**, directly or through another resource. A command using `db` fails as `MISSING_ENV` naming `DB_URL` before anything is created, and its help and `--schema` list `DB_URL` and `DB_UNREACHABLE`. A command that does not use it never needs `DB_URL`.
- **`dispose(value, { log, signal })`** runs after the command ends: after its data, its failure or its cancellation, and after a dry run. Each `dispose` gets 2 s; one that throws or runs longer is logged to stderr and never changes the outcome, since failing a write that already applied would lead the caller to run it twice.
- **One variable, one schema.** Two resources, or a resource and a command, that declare `DB_URL` must declare it with the same JSON Schema, best by exporting one schema; `createCli` rejects two different ones. One Error Code declared with two Exit Classes is rejected too.

## A resource that uses another

```ts
import { defineResource } from "@duyquangnvx/agentcli";
import { db } from "./db.ts";

interface Bookmark {
  readonly id: number;
  readonly url: string;
}

export const bookmarks = defineResource({
  uses: { db },
  create: (ctx) => ({
    async find(id: number): Promise<Bookmark | undefined> {
      const [row] = await ctx.db.query("select id, url from bookmarks where id = $1", [id]);
      return row && { id: Number(row.id), url: String(row.url) };
    },
  }),
});
```

`create` gets `ctx.db`, typed from `db`'s `create`. Each resource is created once per call, after the ones it uses, and disposed in reverse: here `db`, then `bookmarks`; `bookmarks`, then `db`. A command that lists both gets the one `db` that `bookmarks` holds. If a `create` throws, what was already created is disposed and the call fails with that `create`'s error.

## Use it from a command

```ts
import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";
import { bookmarks } from "./bookmarks.ts";

export const show = defineCommand({
  description: "Show one bookmark by its id.",
  input: z.object({ id: z.number().int().describe("The bookmark's id") }),
  output: z.object({ id: z.number(), url: z.string() }),
  positionals: ["id"],
  uses: { bookmarks },
  examples: [{ input: { id: 1 } }],
  errors: { NOT_FOUND: { exit: "notFound", description: "No bookmark has that id." } },
  async run({ id }, ctx) {
    const found = await ctx.bookmarks.find(id);
    if (!found) throw ctx.fail("NOT_FOUND", `No bookmark with id ${id}.`);
    return found;
  },
});
```

- **A command sees only what it lists.** Reading `ctx.db` here is a type error, since `show` lists only `bookmarks`.
- **A `uses` key cannot name a field the Context already has**: `env`, `log`, `fetch`, `openFile`, `signal`, `fail`, `cli`, `clock`, `page`, `resume` or `again`. It is a type error and a `createCli` issue.
- **`fetch` in `create` follows the command's phase.** It sends any method while `create` runs and in `run` or `apply`, and only reads while `plan` runs, as `ctx.fetch` does: a client that POSTs from `plan` fails as `UNSAFE_METHOD_IN_PLAN`, so a dry run never writes through a resource. A token refresh inside `create` still goes out on a dry run.
- **SIGINT or SIGTERM aborts `ctx.signal`** in `create`, `run`, `plan` and `apply`, and cancels every request in flight. No further `create` starts, and no later phase: a `plan` that returns after the signal never reaches `apply`. A call whose running phase ends within 2 s keeps its own outcome; past that, the resources are disposed and the call exits 130 or 143 with no Error Line.

## Replace it in a test

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createCli, replace } from "@duyquangnvx/agentcli";
import { bookmarks } from "./bookmarks.ts";
import { show } from "./show.ts";

const cli = createCli({ name: "bookmarks", version: "0.1.0", commands: { show } });

test("a missing bookmark fails as NOT_FOUND", async () => {
  const empty = replace(bookmarks, { find: async () => undefined });
  const r = await cli.run(["show", "9"], { resources: [empty] });
  assert.equal(r.error?.code, "NOT_FOUND");
});
```

`replace(resource, fake)` checks `fake` against `create`'s return type. A replaced resource, and the resources only it uses, are never created or disposed and need none of their variables: this test sets no `DB_URL`. To test cancellation, pass `signal` and abort it with `"SIGINT"` or `"SIGTERM"` as its reason: `controller.abort("SIGTERM")`.
