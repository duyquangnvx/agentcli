---
title: defineCommand
description: Define a command's input, effect, output, environment, Error Codes and what it does, and use everything on its ctx.
type: reference
version: 0.3.x
prerequisites: [index]
related: [create-cli, define-resource, contract]
---

# defineCommand

`defineCommand(def)` turns a definition into a Command. Place it in the tree you pass to [`createCli`](create-cli.md). The definition's shape decides what kind of command it is, and TypeScript types `ctx` and each callback from that shape. This page assumes the [setup](../index.md#install).

```ts
import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

export const greet = defineCommand({
  summary: "Greet someone by name.",
  input: z.object({
    name: z.string().describe("Who to greet"),
    loud: z.boolean().default(false).describe("Shout the greeting"),
  }),
  output: z.object({ greeting: z.string() }),
  positionals: ["name"],
  examples: [{ input: { name: "Ada" } }, { description: "Shouting", input: { name: "Ada", loud: true } }],
  run: ({ name, loud }) => ({ greeting: loud ? `HELLO, ${name.toUpperCase()}!` : `Hello, ${name}.` }),
  render: ({ greeting }) => greeting,
});
```

Piped, `acme greet Ada --loud` prints `{"greeting":"HELLO, ADA!"}` and exits 0. On a terminal it prints `HELLO, ADA!`, the result of `render`.

## Kinds of command

| Kind | Declare | Does its work in |
|---|---|---|
| Read | nothing, or `effect: "read"` | `run(input, ctx)` |
| List Command | `list: { limit }`, an array `output` | `run`, returning `ctx.page(items, cursor)` while more items remain |
| Read job | `job: { done(status) }`, `output` | `run`, one status check that the framework repeats |
| Write | `effect: "write"`, `output` | `plan(input, ctx)`, then `apply(changes, ctx)` |
| Destructive | `effect: "destructive"`, `target`, `output` | `plan`, then `apply`, and only when `--confirm` repeats the Target |
| Write job | `effect: "write"` or `"destructive"`, `job: { resume: statusCommand }`, no `output` | `plan`, then `apply`, which returns `ctx.resume(statusInput)` |

`createCli` rejects a definition that mixes these up, such as `job` on a List Command or `target` on a read command, and lists every issue in one error.

## Fields every command has

- **`summary`** (required): the command's Summary, one line of at most 80 characters that says what it does. Root and group help list each command by it, and `--schema` carries it.
- **`description`**: optional. The rest of what the command does and when to use it, shown in the command's own help after the Summary, and in `--schema`.
- **`input`** (required): a `z.object`. Each key becomes a `--kebab-case` flag. Every field needs `.describe()`, which becomes the flag's help text, and every key must be camelCase. Use `z.object({})` for a command that takes no input. A rule across fields, from `.refine()`, `.superRefine()` or `.check()` on the object, runs on every call and fails `INVALID_INPUT` with its message.
- **`positionals`**: input keys that may also be passed by position, in order. A required positional cannot come after an optional one, and an array positional must be last.
- **`output`**: a zod schema the result is checked against. A result that fails it, or that JSON cannot hold, fails the call as `OUTPUT_INVALID` (exit 1). Every kind except a plain read and a write job requires it. `--fields` uses it to know which paths can be selected.
- **`examples`**: optional, and recommended. Each is `{ description?, input }`, with `input` typed against the schema and the `input` of the Resources the command uses, such as `server`. `createCli` checks that every example renders to a Command Line that parses back to the same input, and that it names each field the command's effect requires, such as `--server` on a `write`. Help and `--schema` show each one as a call; a destructive command's examples are shown as `--dry-run` calls.
- **`render(data)`**: text for a person on a terminal. Piped output is always JSON. `--fields` turns `render` off.
- **`env`**, **`errors`**, **`uses`**: see [Environment](#environment), [Errors](#errors) and [defineResource](define-resource.md).
- **`savesFiles: true`**: the command writes [Output Files](#output-files) with `ctx.saveFile`, and takes `--output-dir`.
- **`requires`**: what the command asks of the Resources it uses, each made by a Resource's `requiring`, such as the OAuth scope its call needs; see [defineResource](define-resource.md#what-a-resource-declares).

### How flags parse

The framework reads each field's kind from its JSON Schema. It does not coerce through zod.

| Field schema | Command Line | Notes |
|---|---|---|
| `z.string()` | `--name Ada`, `--name=Ada` | |
| `z.number()` | `--ratio 1.5`, `--ratio 2e3` | Read as a JSON number before validation; `0x2`, `+2`, `.5` or ` 2` fails `INVALID_INPUT`. Do not use `z.coerce`. A negative number such as `-3` works as a positional. |
| `z.int()` | `--count 3` | Read as decimal digits, `-?(0\|[1-9][0-9]*)`, before validation; `1e1`, `1.0` or `03` fails `INVALID_INPUT`. Its range is the schema's, such as `.positive()`. A negative integer such as `-3` works as a positional. |
| `z.boolean()` | `--loud`, `--no-loud` | A switch. Give it `.default(false)` so that leaving it out is valid. |
| `z.enum([...])` | `--state open` | |
| `z.array(z.string())` | `--tag a,b` or `--tag a --tag b` | A flag splits on commas, and so does a positional: `cmd a,b c` gives three items. `'["a,b"]'` passes a JSON array whole. |
| `z.record(z.string(), z.string())` | `--set a=1 --set 'b=x, y'` | One `key=value` pair per flag, split at the first `=`; the value is taken whole, commas and spaces included. `'{"a":"1"}'` passes a JSON object, and the forms merge. A key given twice fails `REPEATED_FLAG`. Values are read by their schema, as a flag of that type is; a record of objects, arrays or JSON takes only JSON. It cannot be a positional. |
| `z.object({...})` | `--filter '{"a":1}'` | JSON, given once. A value that does not parse fails as `INVALID_JSON`. |

`--input '{"name":"Ada"}'`, `--input @file.json` and `--input -` (stdin) give the whole input as JSON, and flags given beside it override its fields. The global flags (`help`, `schema`, `json`, `input`, `fields`, `dryRun`, `version`) cannot be field names, and neither can the fields the framework adds (`confirm`, `limit`, `cursor`, `export`, `outputDir`, `wait`). A field whose name looks like a credential, such as `password`, `apiKey` or `accessToken`, is rejected: read it from [`env`](#environment) instead, so that it stays out of shell history.

## Read commands

`run(input, ctx)` returns the data, or a promise of it. A plain read needs no `output`, though declaring one gives callers a schema. `--dry-run` on a read command fails as `DRY_RUN_UNSUPPORTED`.

## Write and destructive commands

A command that changes state splits its work in two:

- **`plan(input, ctx)`** reads the current state and returns everything `apply` will do. It must not change anything. Requests that `ctx.fetch` sends during `plan` may only use `GET`, `HEAD`, `OPTIONS` or `TRACE`. Any other method fails as `UNSAFE_METHOD_IN_PLAN` before it is sent.
- **`apply(changes, ctx)`** receives exactly what `plan` returned, makes the change, and returns the data, which is checked against `output`.

`--dry-run` calls only `plan`, after creating the Resources the command uses, so a Dry Run fails where the call would, such as when nobody is signed in. It prints `plan`'s return value on stdout and writes `{"dryRun":{"command":"<the call that makes the change>"}}` as the last line of stderr. Callers read that value, so return something meant for them, not internal state such as file handles. A `File`, `Blob` or `FormData` in it, such as an upload's body, prints as what describes it, never its contents, as [`openFile`](#the-ctx) says.

```ts
import { readFile, writeFile } from "node:fs/promises";
import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const Note = z.object({ id: z.number(), text: z.string() });
const storeEnv = z.object({
  NOTES_FILE: z.string().describe("Path to the JSON file that holds the notes"),
});

const load = async (path: string) =>
  z.array(Note).parse(JSON.parse(await readFile(path, "utf8").catch(() => "[]")));

export const remove = defineCommand({
  summary: "Remove a note by its id.",
  input: z.object({ id: z.number().int().describe("The note's id, from `notes list`") }),
  output: Note,
  positionals: ["id"],
  env: storeEnv,
  errors: { NOTE_NOT_FOUND: { exit: "notFound", description: "No note has that id." } },
  effect: "destructive",
  target: "id",
  examples: [{ input: { id: 3 } }],
  plan: async ({ id }, ctx) => {
    const note = (await load(ctx.env.NOTES_FILE)).find((n) => n.id === id);
    if (!note) throw ctx.fail("NOTE_NOT_FOUND", `No note has id ${id}.`);
    return { remove: note };
  },
  apply: async ({ remove: note }, ctx) => {
    const kept = (await load(ctx.env.NOTES_FILE)).filter((n) => n.id !== note.id);
    await writeFile(ctx.env.NOTES_FILE, JSON.stringify(kept));
    return note;
  },
});
```

With notes 1, 2 and 3 in the file:

| Call | Result |
|---|---|
| `notes remove 3 --dry-run` | Prints `{"remove":{"id":3,...}}`. The last stderr line is `{"dryRun":{"command":"notes remove 3 --confirm 3"}}`. Exit 0, nothing changed. |
| `notes remove 3` | `CONFIRMATION_REQUIRED`, exit 2, nothing changed. |
| `notes remove 3 --confirm 2` | `CONFIRMATION_MISMATCH`, exit 2, nothing changed. |
| `notes remove 3 --confirm 3` | Prints `{"id":3,...}`, exit 0. The file now holds notes 1 and 2. |
| `notes remove 9 --confirm 9` | `NOTE_NOT_FOUND`, exit 3. `plan` threw, so `apply` never ran. |

### Target

`target` names the input field that says what the command changes, such as an account or an environment. It must be a required field that is not nullable, an object or JSON. The caller names it on every call, because it never comes from a default or a config file.

- On a **destructive** command `target` is required. The framework adds `--confirm <target>`, which must repeat the Target's value. The value is parsed through the Target field's own schema, so `--confirm 3` matches a numeric `id` of 3. A destructive command's input must not have its own `confirm` field.
- On a **write** command `target` is optional. It is published in `--schema`, and no `--confirm` is required.

### A write that stops part-way: `ctx.applied`

A `write` or `destructive` command that is not a job and changes several things in one call, such as a batch at a time, declares `applied`, a zod schema of what it reports having changed, and calls `ctx.applied(value)` from `apply` after each step. Each call replaces the last value, checked and taken as its JSON then, so changing the value afterwards changes nothing. When the call then fails, for whatever reason, the Error Line carries the last value as `applied`: a failure the framework raised, such as `UNAVAILABLE` from `ctx.fetch`, a code the command declares, a crash as `INTERNAL`, and a `CANCELLED` past the [Cancel Grace](contract.md#cancelling-a-call). The failure keeps its own code, Exit Class and details, such as `retryAt`, and its hint ends with "applied lists what the call had changed before it stopped; to finish, re-run with only the rest." Once `apply` returns, the changes are done and the value is dropped: a call that succeeds or returns `ctx.again` prints no `applied`, and neither does a failure after `apply`, such as data that fails `output`.

```ts
// Illustrative: `api` is a Resource of the CLI's own, an API Client.
export const set = defineCommand({
  summary: "Set translations, 50 keys a request.",
  input: z.object({ values: z.record(z.string(), z.string()).describe("Key to text") }),
  output: z.object({ written: z.number() }),
  applied: z.object({ written: z.array(z.string()).describe("The keys already set") }),
  effect: "write",
  uses: { api },
  plan: ({ values }) => chunks(Object.entries(values), 50),
  apply: async (batches, ctx) => {
    const written: string[] = [];
    for (const batch of batches) {
      await ctx.api.request("PUT", "/translations", { body: Object.fromEntries(batch) });
      written.push(...batch.map(([key]) => key));
      ctx.applied({ written });
    }
    return { written: written.length };
  },
});
```

A 503 on the second batch ends with `{"error":{"code":"UNAVAILABLE",...,"details":{"retryAt":"..."},"applied":{"written":[...the first 50 keys]},"retryable":true}}` and exit 4.

- `--schema` publishes `applied` beside `output`, and help says the command carries one, so a caller knows its shape before calling.
- A value that fails the schema, or that JSON cannot hold, is left out with a line on stderr saying why; the failure is otherwise unchanged.
- The Exit Class stays the failure's own, because the framework cannot tell whether the write is idempotent. Re-running the whole call is safe only when it is, as a write that sets values is; a write that creates things re-runs with only what `applied` leaves out. [ADR 0053](../../../../docs/adr/0053-a-failed-write-carries-its-applied-part.md) records why.
- `plan`, a read command and a Job Command have no `ctx.applied`, and `createCli` rejects `applied` on a read command or a write job.

### A write that is still waiting: `ctx.again`

A `write` command that is not a job may return `ctx.again(data)` from `apply` when the change has started but is not finished, such as a sign-in waiting for a person to approve it. `data` is checked against `output` and printed, and the last stderr line is `{"next":{"command":"<the same call>"}}`. The caller repeats that call to go on. A destructive command's `ctx` has no `again`.

## List Commands

`list: { limit }` makes a read command a List Command. The framework adds `--limit` (default `limit`, an integer of at least 1, with no upper bound) and `--cursor` to the input, and `run` receives both. `output` must be an array schema. When more items remain, return `ctx.page(items, cursor)` instead of the items. `cursor` is any string your command can resume from.

```ts
import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const ALL = Array.from({ length: 120 }, (_, i) => ({ id: i + 1 }));

export const items = defineCommand({
  summary: "List items, oldest first.",
  input: z.object({}),
  output: z.array(z.object({ id: z.number() })),
  list: { limit: 50 },
  errors: { INVALID_CURSOR: { exit: "usage", description: "--cursor is not one this command returned." } },
  run: ({ limit, cursor }, ctx) => {
    if (cursor !== undefined && !/^\d+$/.test(cursor)) {
      throw ctx.fail("INVALID_CURSOR", `"${cursor}" is not a cursor this command returned.`);
    }
    const start = Number(cursor ?? 0);
    const page = ALL.slice(start, start + limit);
    return start + limit < ALL.length ? ctx.page(page, String(start + limit)) : page;
  },
});
```

`acme items --limit 2` prints `[{"id":1},{"id":2}]`, and its last stderr line is `{"next":{"command":"acme items --limit 2 --cursor 2","cursor":"2"}}`. On the last page there is no `next` line. `--schema` marks the command with `list: { limit: 50 }`.

### Export

Every List Command also takes `--export` and `--output-dir`, and reads `AGENTCLI_OUTPUT_DIR`, with no code of its own and without `savesFiles`. `--export` calls `run` page by page through the cursor and writes each item, after `--fields`, as one JSON line into a new [Output File](#output-files) named `<command path>-<UTC time>-<4 random characters>.jsonl`, in the Output Folder chosen and checked as for `ctx.saveFile`, `OUTPUT_NOT_WRITABLE` before the first page included. Instead of the items it prints `{"count","file":{"path","size","type":"application/jsonl"}}`. Each page is written as it arrives into a hidden temporary file in the same folder, which takes the Output File's name only when the export ends, holding whole pages only: a call cancelled before then, or a rename that fails, leaves nothing at that name, and the rename's error replaces a failed page's.

- **Size**: under `--export`, `--limit` is the total number of items to write, 10000 by default, and each page asks `run` for the command's own `list.limit`, or fewer for the last one; the caller does not set the page size. `--per-page` and `--page-size` fail as `UNKNOWN_FLAG` (exit 2), with a hint saying so. `--limit`'s JSON Schema `default` stays `list.limit`, and its description in help and `--schema` states the total. See [ADR 0051](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0051-limit-is-the-total-under-export.md).
- **Reaching `--limit`** with items left is a success: exit 0, and `next` is the same export from where it stopped, `--cursor` included, which writes a new file. `acme items --export --limit 100` prints `{"count":100,"file":{...}}` and ends stderr with `{"next":{"command":"acme items --limit 100 --cursor 100 --export","cursor":"100"}}`.
- **A page that fails** ends the call with its own error and Exit Class, so a `429` stays a retryable `UNAVAILABLE`. Its `details` gain `export: { count, path, cursor }`, the lines written, the file, and the cursor of the page that failed (none when it was the first), beside the error's own details, and its `hint` ends with `Resume the export with: <the export from that cursor>`, unless the failure is `INTERNAL`, a bug that resuming would repeat. Every line already in the file is whole JSON: a disk write that fails part way through a page drops that page's lines.
- **Resuming writes a new file**, never appends; files of one export join with `cat`.
- **A cursor that does not move**: a page that returns the cursor it was called with stops the export as `OUTPUT_INVALID`, a bug in the command, with `details.export` and no resume line, since resuming would loop again. Its items are not written. An empty page with a new cursor is fine.
- **`--output-dir` without `--export`** fails as `INVALID_INPUT` (exit 2), `details: { flag: "--output-dir" }`, on a List Command that does not declare `savesFiles`, and `createCli` rejects an example that gives `outputDir` without `export`. `AGENTCLI_OUTPUT_DIR` set without `--export` is ignored.

## Output Files

A command whose result is too large or too binary to print, such as an image or an export, declares `savesFiles: true` and hands the content to `ctx.saveFile(data, options?)`. It writes the content as a new Output File and returns an `OutputFile`, `{ path, size, type }`, to put in the data: `path` is absolute and native, `size` is in bytes, and `type` is a MIME type or `""`. Declare it in `output` with the exported schema `outputFile`.

```ts
import { defineCommand, outputFile } from "@duyquangnvx/agentcli";
import { z } from "zod";

export const chart = defineCommand({
  summary: "Draw a chart of the week's sales as an SVG file.",
  input: z.object({ title: z.string().describe("The chart's title") }),
  output: z.object({ chart: outputFile }),
  savesFiles: true,
  run: async ({ title }, ctx) => ({
    chart: await ctx.saveFile(`<svg xmlns="http://www.w3.org/2000/svg"><title>${title}</title></svg>`, {
      type: "image/svg+xml",
    }),
  }),
});
```

Piped, `acme chart --title Sales` prints `{"chart":{"path":"/home/ada/project/.acme/output/chart-20261204T153012Z-a1b2.svg","size":66,"type":"image/svg+xml"}}`.

`--schema` publishes each `outputFile` as `{"$ref":"#/$defs/OutputFile"}`, so an agent, and the [testkit's `output-file` check](testkit.md#checks), tell an Output File from other data. The id `OutputFile` is `outputFile`'s: a command whose input, output or env gives it to a schema of its own is a `createCli` issue.

- **`data`**: a `Blob`, a `Uint8Array`, a `string` (written as UTF-8) or a `ReadableStream<Uint8Array>`, such as a `ctx.fetch` response's `body`, which goes to disk as it arrives.
- **`options.type`**: the MIME type, by default the `Blob`'s `type`, else the one `extension` names in [`openFile`'s table](#the-ctx), else `""`.
- **`options.extension`**: the file name's extension, with or without its dot, by default the one `type` names in that table, else none. It is letters and digits, with `.`, `+` or `-` between them; any other fails the call as `INTERNAL`.
- **The folder**, the Output Folder, is the first of: `--output-dir <dir>`, which `savesFiles` adds to the command and every List Command takes for [`--export`](#export); `AGENTCLI_OUTPUT_DIR`, which every CLI on agentcli reads; and `.<bin>/output/` in the working folder, which holds a `.gitignore` of `*` so git leaves it out. A relative `--output-dir` or `AGENTCLI_OUTPUT_DIR` counts from the working folder. The first two write straight into the folder, with no `.<bin>/` and no `.gitignore`. Help and `--schema` list both. Folders the call makes are `0700`. See [ADR 0050](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0050-the-output-folder-is-in-the-working-folder.md).
- **The name** is `<command path>-<UTC time>-<4 random characters>.<extension>`, such as `chart-20261204T153012Z-a1b2.svg`. The file is `0600`. The name is claimed first, as an empty file created only if nothing holds it, so a save never replaces a file: a taken name gets new random characters, and after 5 taken names the call fails as `INTERNAL`. The content is written under a temporary name in the same folder and renamed over the claim once whole, so a caller never sees part of it.
- **Before the work**, a Dry Run included, the call makes the folder and opens a new file in it once. A refusal there (`EPERM`, `EROFS`, `EACCES`), or a file where a folder should be, fails as `OUTPUT_NOT_WRITABLE` (exit 5), naming the folder, with a hint to set `AGENTCLI_OUTPUT_DIR` or pass `--output-dir`. Nothing falls back to the system's temporary folder, which an agent's sandbox may not let it read.
- **A stream that fails**, or a call cancelled while `saveFile` writes, leaves no file behind, the temporary one included. The call fails with the stream's error, or ends as a cancelled call does.
- **Saving changes nothing else**: a command that downloads a file stays a read, with no `plan`, `apply` or `--confirm`.
- The CLI never removes an Output File, so a printed path stays valid for the next command; the Output Folder is safe to delete. Pick a bin name that differs from well-known tools such as `aws`, since a call from the home folder writes to `~/.<bin>/output/`.

`ctx.saveFile` is on `ctx` only when the definition declares `savesFiles: true`; reaching it otherwise, past the type, fails the call as `INTERNAL`.

## Job Commands

A Job Command waits on work that goes on outside the call, such as a deploy. It takes `--wait <seconds>`, an integer from 0 to 600 that defaults to 600. `--wait 0` checks once.

**A read job** reports on the work. Declare `output` and `job: { done(status) }`. Each call of `run` makes one check and returns the status. The framework calls it again until `done(status)` is true or the wait ends, sleeping 1 s after the first check and doubling the sleep each time, up to 10 s.

**A write job** starts the work. Declare `job: { resume: statusCommand }` in place of `output`, where `statusCommand` is a read job in the same tree. `apply` starts the work and returns `ctx.resume(statusInput)`, which is typed by the status command's input. The call then continues with the status command's checks, and the output is the status command's.

```ts
import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const API = "https://deploy.example.com/v1";
const Deploy = z.object({ id: z.string(), state: z.enum(["running", "live", "failed"]) });

export const status = defineCommand({
  summary: "Show a deploy's state, waiting until it is live or failed.",
  input: z.object({ id: z.string().describe("The deploy id, from `acme deploy`") }),
  output: Deploy,
  positionals: ["id"],
  job: { done: (deploy) => deploy.state !== "running" },
  run: async ({ id }, ctx) => Deploy.parse(await (await ctx.fetch(`${API}/deploys/${id}`)).json()),
});

export const deploy = defineCommand({
  summary: "Deploy a version to an environment and wait until it is live.",
  input: z.object({
    env: z.enum(["staging", "production"]).describe("The environment to deploy to"),
    release: z.string().describe("The release to deploy, such as 1.4.0"),
  }),
  effect: "write",
  target: "env",
  job: { resume: status },
  plan: ({ env, release }) => ({ env, release }),
  apply: async (changes, ctx) => {
    const response = await ctx.fetch(`${API}/deploys`, { method: "POST", body: JSON.stringify(changes) });
    const { id } = z.object({ id: z.string() }).parse(await response.json());
    return ctx.resume({ id });
  },
});
```

Register both, for example as `commands: { deploy: { start: deploy, status } }`. When the wait ends before the work does, the call prints the latest status, exits 0, and writes `{"next":{"command":"acme deploy status d-42"}}`. That call waits again.

After `apply` has returned `ctx.resume`, every failure of the call adds `The job was started; check on it with: <status call>` to its hint. A failure that would have been retryable exits 1 instead, because re-running the write would start a second job. The status command's `env`, `errors` and `uses` join the write job's.

## Environment

`env` is a `z.object` of the environment variables the command reads. Each name must be UPPER_SNAKE_CASE and have `.describe()`. Each schema must accept a string, so use `z.coerce.number()` or `z.stringbool()` for a variable that is not a string. A variable is optional only when you make it `.optional()` or give it a `.default()`. A variable that several commands or Resources read must have one schema, description included, so declare the `z.object` once, export it, and reuse it. `createCli` reports two different schemas for one name.

Before any work starts, the framework parses the declared variables. A required one that is unset or empty fails as `MISSING_ENV`, and one that fails its schema fails as `ENV_INVALID`. Both exit 2 and name the variables without showing their values. `ctx.env` holds the parsed values and only those: reading an undeclared variable is a type error.

Under `main()`, the variables are also read from the env file at `<configDir>/.env`, and the process environment wins over the file. See [createCli](create-cli.md#the-env-file).

## Errors

`errors` declares the Error Codes the command fails with, each with its Exit Class and a description. They are published in help and in `--schema`, so a caller knows before calling which failures a re-run can fix.

```ts
import type { ErrorCodes } from "@duyquangnvx/agentcli";

export const weatherErrors = {
  CITY_NOT_FOUND: { exit: "notFound", description: "No city has that name." },
  QUOTA_SPENT: { exit: "retryable", description: "The API quota is spent until the next hour." },
} satisfies ErrorCodes;
```

Pass it as `errors: weatherErrors`, or spread it with codes of the command's own: `errors: { ...weatherErrors, CITY_AMBIGUOUS: { ... } }`.

The Exit Classes are `failure` (exit 1), `usage` (2), `notFound` (3), `retryable` (4) and `permission` (5).

To fail, `throw ctx.fail(code, message, options)`. `code` is typed as one of the command's declared codes, including those of the Resources it uses. The options are:

- **`hint`**: what the caller should do next.
- **`details`**: any JSON, such as `{ retryAt }`. Details that throw while serialised, such as a BigInt or a throwing `toJSON`, are left out of the Error Line, with a stderr line before it saying why; the code and message stay.
- **`cause`**: the original error.

A `usage` failure that has no hint gets the command's usage line as its hint.

To hand the caller the call that helps, put `ctx.commandLine(command, input)` in the hint or the details. `command` is a command of this CLI, named by its definition, and `input` is typed by its input together with the input of the Resources it uses, such as `--account`. It returns the Command Line, quoted for POSIX sh as [the Contract](contract.md#the-command-line) states, checked to parse back to `input`, with the CLI's name first and no global flag. A `destructive` command comes back as its dry run, so no call handed back is ready to delete. An input that does not survive its Command Line, or a command the CLI does not hold, fails the call as `OUTPUT_INVALID`.

```ts
// Illustrative: inside run, where `cities` is another command of this CLI.
throw ctx.fail("CITY_NOT_FOUND", `No city named "${city}".`, {
  hint: `Check the spelling, or list the known cities. Run: ${ctx.commandLine(cities, { query: city })}`,
});
```

- A code must not be one the framework uses ([the full list](contract.md#error-codes)). `NOT_FOUND` is free, while `INVALID_INPUT` and `UNAVAILABLE` are taken.
- A `CliError` with a code the command does not declare, and any other thrown value, fails the call as `INTERNAL` (exit 1) with its stack on stderr. That is a bug in the CLI.
- A failure the framework raised, such as `UNAVAILABLE`, cannot be rethrown with other details or another hint. To tell the caller what a write had changed before it failed, report it with [`ctx.applied`](#a-write-that-stops-part-way-ctxapplied) and let the failure through.

## The ctx

Every callback gets `ctx`. `ctx.env`, `ctx.fail` and the fields that `uses` adds are typed from the definition.

| Field | What it is |
|---|---|
| `env` | The declared variables, parsed. |
| `log(message)` | Progress and diagnostics. It goes to stderr, before the Framework Line, and never into the data. |
| `fetch(url, init)` | `fetch` with a deadline and failure classification. See [ctx.fetch](#ctxfetch). |
| `openFile(path)` | A `File` for the path, a relative one counting from the call's working folder (`cli.run`'s `cwd`), read only when `fetch` sends it as a body or `FormData` part. Its `type` comes from the extension, ignoring case, for common upload types (images, PDF, text, JSON, audio, video, zip, gzip), and is `""` for any other; override it with `new File([file], file.name, { type })`, which stays unread too. A missing path fails as `FILE_NOT_FOUND` (exit 2), a folder as `NOT_A_FILE` (2), and an unreadable file as `FILE_ACCESS_DENIED` (5). Printed data, error details and a Dry Run's changes show a `File` from `openFile` as `{ path, size, type }`, `path` being the absolute, native path the given one resolves to in the working folder, so the next command can take it; any other `File` as `{ name, size, type }`, a rewrapped one included; a `Blob` as `{ size, type }`; and a `FormData` as its parts in order, `[{ name, value }]`, a file part's `value` shown as a `File` is. |
| `signal` | An `AbortSignal` that aborts when SIGINT or SIGTERM cancels the call. `ctx.fetch` already follows it; pass it to anything else that can be cancelled. |
| `cli` | `{ name, version, packageName, packageDir, registry, docs, changelog }`. `packageDir` is the folder of the `package.json` that `packageFrom` found. `packageName` is the npm package's `name` from `package.json`. `registry` is the one the CLI installs from: [`createCli`'s `registry`](create-cli.md#config), else `publishConfig.registry`, else `null` for the one npm is configured with. `packageName` and the paths are `null` when `createCli` got `version` instead of `packageFrom`, and the paths are absolute otherwise; `packageName` is also `null` when `package.json` names no package, and `docs` and `changelog` are `null` when `package.json` declares none. |
| `clock` | `{ now(), sleep(ms, signal) }`. Use it instead of `Date.now` and `setTimeout`, so that tests can fake time. |
| `fail(code, message, options)` | Returns the `CliError` to throw. See [Errors](#errors). |
| `commandLine(command, input)` | The Command Line that calls another command of this CLI. See [Errors](#errors). |
| `saveFile(data, options)` | Only in a command that declares `savesFiles: true`. Writes an Output File; see [Output Files](#output-files). |
| `page(items, cursor)` | List Commands only. |
| `again(data)` | Only in `apply` of a `write` command that is not a job. |
| `applied(value)` | Only in `apply` of a change that declares `applied`. Reports what the call has changed so far; see [A write that stops part-way](#a-write-that-stops-part-way-ctxapplied). |
| `resume(input)` | Only in `apply` of a write job. |
| *your `uses` keys* | The value each Resource's `create` returned. |

### ctx.fetch

`ctx.fetch(url, init)` takes a `string` or `URL`, not a `Request`, and the `init` that `fetch` takes, without `signal`, plus `timeoutMs` and `idempotent`. It sends each request once, under a deadline of 30 s by default for the whole exchange, body included, with extra time allowed to upload a large body. It reads the whole response body before it returns. It never retries: the caller re-runs the call, and the Error Code tells them whether that is safe. Under `main()` it goes through the proxy `HTTPS_PROXY` or `HTTP_PROXY` names, except for the hosts in `NO_PROXY`, and an invalid proxy variable fails it as `ENV_INVALID`; see [cli.main](create-cli.md#climain).

| What happened | Outcome |
|---|---|
| Any status other than those below | Returned to your code. Handle 4xx yourself, for example by turning 404 into your own `notFound` code. |
| 429 or 503 | `UNAVAILABLE` (exit 4, retryable), with `details.retryAt` from `Retry-After` when the server sent it. |
| Another 5xx, a timeout, or a lost connection, for an idempotent request | `UNAVAILABLE` (exit 4): re-sending is safe. |
| The same for a request that is not idempotent | `UNANSWERED` (exit 1): the request may have been applied, so check before re-running. |
| The connection never opened | `UNAVAILABLE` (exit 4). |
| The server's certificate failed verification, on the first request or a followed redirect | `CONNECTION_NOT_SECURE` (exit 1): re-running is safe, but fails the same way until the certificate verifies. |
| Another TLS failure (an OpenSSL `ERR_SSL_*` code), which can come before or after the request is written | The same as a lost connection. |
| The call was cancelled while the request was in flight | The same as a timeout. |

Give every status your command can get its own declared code, so that no API answer ends as `INTERNAL`:

```ts
import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const Weather = z.object({ city: z.string(), tempC: z.number() });

export const current = defineCommand({
  summary: "Show the current temperature in a city.",
  input: z.object({ city: z.string().describe("The city's name") }),
  output: Weather,
  env: z.object({ WEATHER_API_KEY: z.string().describe("API key for api.weather.example") }),
  errors: {
    CITY_NOT_FOUND: { exit: "notFound", description: "No city has that name." },
    KEY_REJECTED: { exit: "permission", description: "The API rejected WEATHER_API_KEY." },
    API_INVALID: { exit: "failure", description: "The API answered with a status or body this CLI cannot use." },
  },
  examples: [{ input: { city: "Hanoi" } }],
  run: async ({ city }, ctx) => {
    const url = `https://api.weather.example/v1/current?city=${encodeURIComponent(city)}`;
    const response = await ctx.fetch(url, { headers: { "x-api-key": ctx.env.WEATHER_API_KEY } });
    if (response.status === 404) throw ctx.fail("CITY_NOT_FOUND", `No city named "${city}".`);
    if (response.status === 401 || response.status === 403) {
      throw ctx.fail("KEY_REJECTED", `The API answered ${response.status} to WEATHER_API_KEY.`, {
        hint: "Set WEATHER_API_KEY to a valid key.",
      });
    }
    const body = Weather.safeParse(await response.json().catch(() => null));
    if (!response.ok || !body.success) {
      throw ctx.fail("API_INVALID", `GET /v1/current answered ${response.status}.`);
    }
    return body.data;
  },
});
```

A request is idempotent when sending it twice leaves the server as sending it once would (RFC 9110). By default the method decides: `GET`, `HEAD`, `OPTIONS`, `TRACE`, `PUT` and `DELETE` are, `POST`, `PATCH` and any other method are not. Set `idempotent: true` on a request the server applies once however often it arrives, such as a `POST` that carries an `Idempotency-Key` you set, so that a lost answer fails `UNAVAILABLE` instead of `UNANSWERED`. Set `idempotent: false` on a `PUT` or `DELETE` the server does not treat so. `ctx.fetch` still sends the request once either way. In `plan`, an idempotent `POST` still fails `UNSAFE_METHOD_IN_PLAN`: idempotent is not read-only. A CLI whose writes are all idempotent sets it in the Resource that wraps `ctx.fetch`.

A 429 or 5xx never reaches this code, because `ctx.fetch` has already failed the call with `UNAVAILABLE` or `UNANSWERED`. [Test a CLI](../guides/test-a-cli.md#fake-the-api) shows how to fake the API.

A redirect is followed only for an idempotent request whose body is not a stream (a `ReadableStream`, or anything with a `Symbol.asyncIterator` method), since a stream cannot be sent again. For any other request the 3xx response is returned to you. Error messages name the method, origin and path, never the query string.

`ctx.fetch` sends `User-Agent: <name>/<version> agentcli/<version>`, the CLI's name and version from `ctx.cli` and then agentcli's, unless the request sets its own `User-Agent`. When the CLI's name or version is not an RFC 9110 token, such as a name with a space or a non-ASCII letter, it sends `agentcli/<version>` alone. A server can tell from it that a CLI is too old for its API. HTTP has no standard answer for that, so read your server's own and `throw cliTooOld(ctx.cli, minimum)`, best in the Resource that wraps `ctx.fetch`. It fails `CLI_TOO_OLD` (exit 1) without declaring the code, with `details: { minimum, current }` and a hint to update the CLI and re-run: with its `update` command where it was installed with setup, or `npx -y <package>@latest` with the package `ctx.cli.packageName` names. When `ctx.cli.registry` is set, that line installs from it as the Setup Line does, such as `npx -y --@acme:registry=https://npm.acme.dev/ @acme/notes@latest` for a scoped package, or with `--registry=<url>` for an unscoped one. A CLI created with `version` has no package name, so its hint names only `update`:

```ts
import { cliTooOld, defineResource } from "@duyquangnvx/agentcli";
import { z } from "zod";

const TooOld = z.object({ error: z.literal("client_too_old"), minimum: z.string() });

export const api = defineResource({
  create: (ctx) => ({
    async get(path: string): Promise<unknown> {
      const response = await ctx.fetch(`https://api.example.com${path}`);
      const body: unknown = await response.json();
      const tooOld = TooOld.safeParse(body);
      if (tooOld.success) throw cliTooOld(ctx.cli, tooOld.data.minimum);
      return body;
    },
  }),
});
```
