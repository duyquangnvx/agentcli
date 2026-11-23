# Test a CLI

`cli.run(argv, options)` runs one call in-process, the way a caller would type it, and returns what that caller would get. Test through it rather than calling `run`, `plan` or `apply` yourself: it covers parsing, validation, the env check and the output a caller reads, so the tests survive any change inside a Command. What stdout, stderr and the exit code mean is in the [README](../../README.md#what-the-calling-agent-gets).

The snippets use Node's own `node:test` and `node:assert`, so they run with `node --test`; with Vitest or Jest the calls are the same and only the assertions change.

## What a call returns

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const show = defineCommand({
  description: "Show one bookmark by its id.",
  input: z.object({ id: z.number().describe("The bookmark's id") }),
  output: z.object({ id: z.number(), url: z.string() }),
  positionals: ["id"],
  examples: [{ input: { id: 1 } }],
  errors: { NOT_FOUND: { exit: "notFound", description: "No bookmark has that id." } },
  run: ({ id }, ctx) => {
    if (id !== 1) {
      throw ctx.fail("NOT_FOUND", `No bookmark with id ${id}.`, {
        hint: "Run `bookmarks list` to see the ids.",
      });
    }
    return { id, url: "https://example.com" };
  },
});

const cli = createCli({ name: "bookmarks", version: "0.1.0", commands: { show } });

test("a found bookmark is the data", async () => {
  const r = await cli.run(["show", "1"]);
  assert.equal(r.exitCode, 0);
  assert.deepEqual(r.data, { id: 1, url: "https://example.com" });
});

test("a missing bookmark fails as NOT_FOUND with exit 3", async () => {
  const r = await cli.run(["show", "9"]);
  assert.equal(r.exitCode, 3);
  assert.equal(r.error?.code, "NOT_FOUND");
  assert.equal(r.stdout, "");
});

test("a mistyped flag is a usage error, exit 2", async () => {
  const r = await cli.run(["show", "--idd", "1"]);
  assert.equal(r.exitCode, 2);
  assert.equal(r.error?.code, "UNKNOWN_FLAG");
});
```

- **`exitCode`**, **`stdout`** and **`stderr`** are what the process would have produced; `stdout` and `stderr` are the lines joined with `\n`.
- **`data`** is the result before it is written to stdout, set when the call succeeded. It equals stdout parsed for plain JSON data, but a value JSON cannot hold stays as it was: a `File` is a `File` in `data` and `{"name","size","type"}` on stdout, never its contents. **`error`** is the Error Line's body, `{ code, message, hint, details, retryable }`, set when it failed. Assert on the Error Code and the exit code, which are stable, rather than on `message`.
- A call runs in JSON mode, as when piped, unless `isTTY: true` is passed; `data`, `error`, `next` and `dryRun` are only set in JSON mode. Pass `isTTY: true` to test the text a person reads, then assert on `stdout` and `stderr`.

## Dry runs and lists

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const list = defineCommand({
  description: "List saved bookmark URLs.",
  input: z.object({}),
  output: z.array(z.string()),
  list: { limit: 2 },
  examples: [{ input: {} }],
  run: ({ cursor }, ctx) =>
    cursor === "2" ? ["https://c.example"] : ctx.page(["https://a.example", "https://b.example"], "2"),
});

const clear = defineCommand({
  description: "Delete every bookmark in a folder.",
  input: z.object({ folder: z.string().describe("The folder to empty") }),
  output: z.object({ removed: z.number() }),
  examples: [{ input: { folder: "inbox" } }],
  effect: "destructive",
  target: "folder",
  plan: () => ({ remove: 3 }),
  apply: ({ remove }) => ({ removed: remove }),
});

const cli = createCli({ name: "bookmarks", version: "0.1.0", commands: { list, clear } });

test("a full page says how to fetch the rest", async () => {
  const first = await cli.run(["list"]);
  assert.deepEqual(first.data, ["https://a.example", "https://b.example"]);
  assert.deepEqual(first.next, { command: "bookmarks list --cursor 2", cursor: "2" });

  const rest = await cli.run(["list", "--cursor", first.next?.cursor ?? ""]);
  assert.deepEqual(rest.data, ["https://c.example"]);
  assert.equal(rest.next, undefined);
});

test("--dry-run returns the plan, changes nothing, and hands back the confirmed call", async () => {
  const r = await cli.run(["clear", "--folder", "inbox", "--dry-run"]);
  assert.deepEqual(r.dryRun, { command: "bookmarks clear --folder inbox --confirm inbox" });
  assert.deepEqual(r.data, { remove: 3 });
});

test("a destructive command runs only when --confirm names its Target", async () => {
  const refused = await cli.run(["clear", "--folder", "inbox"]);
  assert.equal(refused.error?.code, "CONFIRMATION_REQUIRED");
  const wrong = await cli.run(["clear", "--folder", "inbox", "--confirm", "archive"]);
  assert.equal(wrong.error?.code, "CONFIRMATION_MISMATCH");
  const done = await cli.run(["clear", "--folder", "inbox", "--confirm", "inbox"]);
  assert.deepEqual(done.data, { removed: 3 });
});
```

- **`next`** is set when a List Command returned `ctx.page(items, cursor)`; its `command` is the Command Line a caller runs for the next page. Feed `next.cursor` back as `--cursor` to walk the pages.
- **`dryRun`** is set when the call was a Dry Run: `{ command }`, the Command Line that makes the change, with `--confirm` for a destructive command, and `data` then holds what `plan` returned. Assert that the store is unchanged too, by reading it back with another call.

## A fake server

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const me = defineCommand({
  description: "Show the signed-in user.",
  input: z.object({}),
  output: z.object({ name: z.string() }),
  examples: [{ input: {} }],
  async run(_input, ctx) {
    const response = await ctx.fetch("https://api.example.com/me", { timeoutMs: 1_000 });
    const { name } = z.object({ name: z.string() }).parse(await response.json());
    return { name };
  },
});

const cli = createCli({ name: "api", version: "0.1.0", commands: { me } });

test("the server's answer reaches the command", async () => {
  const sent: string[] = [];
  const fetch: typeof globalThis.fetch = async (url) => {
    sent.push(String(url));
    return Response.json({ name: "Ann" });
  };
  const r = await cli.run(["me"], { fetch });
  assert.deepEqual(r.data, { name: "Ann" });
  assert.deepEqual(sent, ["https://api.example.com/me"]);
});

test("a refused connection fails as UNAVAILABLE, retryable", async () => {
  const fetch: typeof globalThis.fetch = async () => {
    throw new TypeError("fetch failed", {
      cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    });
  };
  const r = await cli.run(["me"], { fetch });
  assert.equal(r.exitCode, 4);
  assert.equal(r.error?.code, "UNAVAILABLE");
});

test("a server that never answers fails at the deadline", async () => {
  const fetch: typeof globalThis.fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    });
  const r = await cli.run(["me"], { fetch });
  assert.equal(r.error?.code, "UNAVAILABLE");
});
```

`fetch` replaces what `ctx.fetch` sends through, so a test plays the server. The framework still applies its deadline and classifies the outcome, so a test sees the same `UNAVAILABLE` or `UNANSWERED` a caller would:

- Answer with a `Response`. A 429 or 503 fails as `UNAVAILABLE`, another 5xx as `UNANSWERED` for a POST or PATCH, and anything below 500 returns to the Command. A POST or PATCH reaches the fake with `redirect: "manual"`, so a fake that plays a redirect for one answers the 3xx itself.
- Throw what Node's `fetch` throws for a network failure: a `TypeError` whose `cause` carries the socket error's `code`. `ECONNREFUSED` and other failures to connect are `UNAVAILABLE`; a dropped connection, such as `UND_ERR_SOCKET`, is `UNANSWERED` for a POST or PATCH, and a certificate that fails verification, such as `DEPTH_ZERO_SELF_SIGNED_CERT`, is `CONNECTION_NOT_SECURE`. Any other thrown error is a bug in the fake and fails as `INTERNAL`.
- Play a server that never answers by rejecting with `init.signal.reason` when `init.signal` aborts, as the real `fetch` does. The deadline works through that signal: a fake that ignores it answers late and passes, or never settles and hangs the test. The deadline then fails as `UNAVAILABLE` for a GET and `UNANSWERED` for a POST or PATCH.

Without `fetch`, `ctx.fetch` uses the global `fetch` and reaches the network.

A Job Command sleeps between its checks for up to 600 s; pass `clock` as well, so the sleeps pass at once. See [Add a long-running command](add-a-long-running-command.md#testing).

## Stdin, environment and the env file

```ts
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const add = defineCommand({
  description: "Save a bookmark.",
  input: z.object({ url: z.string().url().describe("The URL to save") }),
  env: z.object({ BOOKMARKS_TOKEN: z.string().describe("Token for the bookmarks API") }),
  positionals: ["url"],
  examples: [{ input: { url: "https://example.com" } }],
  run: ({ url }, ctx) => ({ url, signed: ctx.env.BOOKMARKS_TOKEN.length > 0 }),
});

const cli = createCli({ name: "bookmarks", version: "0.1.0", commands: { add } });
const env = { BOOKMARKS_TOKEN: "t0ken" };

test("--input - reads the input from stdin", async () => {
  const r = await cli.run(["add", "--input", "-"], { env, stdin: '{"url":"https://example.com"}' });
  assert.deepEqual(r.data, { url: "https://example.com", signed: true });
});

test("--input - without stdin fails instead of waiting", async () => {
  const r = await cli.run(["add", "--input", "-"], { env });
  assert.equal(r.error?.code, "STDIN_IS_TTY");
});

test("a missing variable fails before the command runs", async () => {
  const r = await cli.run(["add", "https://example.com"]);
  assert.equal(r.error?.code, "MISSING_ENV");
});

test("a variable may come from the env file", async () => {
  const envFile = join(await mkdtemp(join(tmpdir(), "bookmarks-")), ".env");
  await writeFile(envFile, "BOOKMARKS_TOKEN=from-file\n");
  const r = await cli.run(["add", "https://example.com"], { envFile });
  assert.equal(r.exitCode, 0);
});
```

- **`stdin`** is what `--input -` reads, as a string. Unset, `--input -` fails with `STDIN_IS_TTY`, as it does when a caller's stdin is a terminal.
- **`env`** is the whole environment the call sees; it is not merged with `process.env`, so a test sets every variable its Command reads. Unset, it is empty.
- **`envFile`** is the path of the `.env` file a Command that declares `env` also reads, under `env`. Unset, no file is read, so a developer's own `~/.config/<cli>/.env` never leaks into a test.

## An invalid definition

```ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const tag = defineCommand({
  description: "Tag a bookmark.",
  input: z.object({ label: z.string() }),
  examples: [{ input: { label: "read-later" } }],
  run: ({ label }) => label,
});

test("createCli names every problem in the Command Tree", () => {
  assert.throws(
    () => createCli({ name: "bookmarks", version: "0.1.0", commands: { tag } }),
    /tag: Input field "label" has no .describe\(\)/,
  );
});
```

`createCli` throws one error listing every problem in the Command Tree, as [Add a command](add-a-command.md#register-it) describes. Importing the module that calls it is therefore a test of every definition: a test file that imports your `cli` fails to load when a Command is invalid, before any call runs.
