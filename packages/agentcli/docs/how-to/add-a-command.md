# Add a command

A Command is one `defineCommand` call. Its `input` schema drives the flags, help, `--schema` and the types `run` sees; register it in the Command Tree you pass to `createCli`. What a caller gets back, the output contract and the exit codes, is in the [README](../../README.md#what-the-calling-agent-gets).

## A command that reads

```ts
import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const Bookmark = z.object({ url: z.string(), title: z.string() });

export const show = defineCommand({
  description: "Show one bookmark by its URL.",
  input: z.object({
    url: z.string().url().describe("The bookmark's URL"),
    withTitle: z.boolean().default(true).describe("Include the page title"),
  }),
  output: Bookmark,
  positionals: ["url"],
  examples: [
    { input: { url: "https://example.com" } },
    { description: "Without the title", input: { url: "https://example.com", withTitle: false } },
  ],
  run: ({ url, withTitle }) => ({ url, title: withTitle ? "Example Domain" : "" }),
});
```

- **`input`** is a `z.object`. Each key becomes a flag in `--kebab-case` (`withTitle` is `--with-title`, a boolean also takes `--no-with-title`), and each field needs a `.describe()`, which help shows. Defaults come from the schema. Every key is declared: `createCli` rejects `z.looseObject()`, `.passthrough()` and `.catchall()`, since an undeclared key has no flag. `createCli` rejects a field named like a credential, such as `apiKey`; read it from `env`.
- **`positionals`** lists the input keys a caller may also pass by position, in order: `bookmarks show https://example.com`.
- **`examples`** is optional; each is a typed input. Help already lists every flag with its type, values, default and position, so write an example where a call combines flags or a value has a format its type does not show, such as a date or a URL; a command without input, or with one obvious flag, needs none. Help renders each example as a Command Line, so one that no longer fits the schema fails the type check and `createCli`. Without examples, help and `--schema` leave them out.
- **`output`**, when set, checks the result: a result that fails it becomes `OUTPUT_INVALID` instead of reaching the caller. `--schema` publishes it, and `--fields` can only name its paths.
- **`effect`** defaults to `read`, which defines `run(input, ctx)`. `ctx.log` writes to stderr, never into the result, as given: keep colour and other ANSI escapes out of it, since piped output must hold none and `ctx` does not say whether a terminal is attached.

## A command that changes state

```ts
import { readFile, writeFile } from "node:fs/promises";
import { CliError, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const env = z.object({
  BOOKMARKS_FILE: z.string().default("bookmarks.json").describe("Path to the JSON store"),
});

const Store = z.array(z.string());

async function load(file: string): Promise<string[]> {
  const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "[]";
    throw error;
  });
  try {
    return Store.parse(JSON.parse(text));
  } catch (cause) {
    throw new CliError("STORE_INVALID", `${file} is not a JSON array of URLs.`, {
      hint: `Fix ${file}, or delete it to start with no bookmarks.`,
      cause,
    });
  }
}

export const remove = defineCommand({
  description: "Delete a bookmark by its URL.",
  input: z.object({ url: z.string().url().describe("The bookmark's URL") }),
  output: z.object({ removed: z.string() }),
  positionals: ["url"],
  examples: [{ input: { url: "https://example.com" } }],
  env,
  errors: {
    NOT_FOUND: { exit: "notFound", description: "No bookmark has that URL." },
    STORE_INVALID: { exit: "failure", description: "BOOKMARKS_FILE is not a JSON array of URLs." },
  },
  effect: "destructive",
  target: "url",
  async plan({ url }, ctx) {
    const urls = await load(ctx.env.BOOKMARKS_FILE);
    if (!urls.includes(url)) {
      throw ctx.fail("NOT_FOUND", `No bookmark for ${url}.`, {
        hint: "Run `bookmarks list` to see saved URLs.",
      });
    }
    return { file: ctx.env.BOOKMARKS_FILE, keep: urls.filter((u) => u !== url), removed: url };
  },
  async apply({ file, keep, removed }) {
    await writeFile(file, JSON.stringify(keep));
    return { removed };
  },
});
```

- **`effect: "write"` or `"destructive"`** replaces `run` with `plan` and `apply`, and needs `output`; mixing them is a type error. `plan` reads state and returns everything `apply` will do, changing nothing. `--dry-run` prints what `plan` returned and stops there, ending stderr with `{"dryRun":{"command"}}`, the call to run to make the change; otherwise `apply` receives it. See [ADR 0001](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0001-dry-run-via-plan-apply.md).
- **`target`** names the input field holding what the command changes. A `destructive` command must declare it, and runs only when `--confirm` repeats it: `bookmarks remove https://example.com --confirm https://example.com`. Without `--confirm` the call fails as `CONFIRMATION_REQUIRED`, with a different value as `CONFIRMATION_MISMATCH`; a dry run needs none and hands back the call with it. The Target must be a required field that is not nullable, an object or JSON. Read what the command changes from that field: the framework confirms only what the call names, so a Target read from `ctx.env` or a config file skips confirmation. See [ADR 0010](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0010-confirm-names-the-target.md).
- **`env`** declares the environment variables the command reads, keyed by name, each UPPER_SNAKE with a `.describe()`. They are checked before `run` or `plan`, a missing one failing as `MISSING_ENV` and a malformed one as `ENV_INVALID`, and `ctx.env` holds only these, parsed. A variable may also come from `~/.config/<cli>/.env`; the environment wins.
- **`errors`** declares each Error Code the command throws, with its Exit Class name (`failure`, `usage`, `notFound`, `retryable` or `permission`) and a description, so `--schema` and help publish it. Throw `ctx.fail(code, message, { hint, details })`, typed by `errors`, or `new CliError(code, message)` from a shared helper; either way the Exit Class comes from the running command's declaration. A code the command does not declare fails as `INTERNAL` naming it, and any other thrown error as `INTERNAL`.
- **Validate what the command reads** from a file or another program with a Zod schema where it is read, and turn a failure into a declared Error Code, as `load` does with `STORE_INVALID`; otherwise a corrupt file surfaces as `INTERNAL`, a bug in the CLI. Handle only the failure you expect, here a missing file, and let any other read error propagate.

## Register it

```ts
import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const list = defineCommand({
  description: "List saved bookmark URLs.",
  input: z.object({}),
  output: z.array(z.string()),
  run: () => ["https://example.com"],
});

const cli = createCli({
  name: "bookmarks",
  version: "0.1.0",
  description: "Bookmarks kept in a JSON file",
  commands: { list, tag: { list } },
});

await cli.main();
```

`commands` is the Command Tree: a key is what the caller types, and a nested object is a group, so `tag: { list }` is called as `bookmarks tag list`. Import each command from its own file and add it here; `cli.main()` in the bin reads `process.argv` and exits with the call's exit code.

`createCli` throws one error listing every problem it finds in the tree: an empty description, an undescribed field, an example that fails its input schema, a positional that is unknown or unreachable, a flag that collides with a global one. Run the CLI once after adding a command to see them. See [ADR 0002](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0002-validate-commands-in-createcli.md).
