# agentcli

A TypeScript framework for CLIs that coding agents write and agents call. One Zod schema per command drives parsing, validation, help, JSON Schema and types.

```sh
npm install @duyquangnvx/agentcli zod
```

```ts
// commands/add.ts
import { z } from "zod";
import { defineCommand } from "@duyquangnvx/agentcli";

export const add = defineCommand({
  description: "Create a todo and return it with its new id.",
  input: z.object({
    title: z.string().min(1).describe("What needs doing"),
    priority: z
      .enum(["low", "medium", "high"])
      .default("medium")
      .describe("Urgency"),
  }),
  output: Todo,
  env: z.object({
    TODO_FILE: z.string().default(".todos.json").describe("Path to the JSON store"),
  }),
  positionals: ["title"],
  examples: [{ input: { title: "Buy milk", priority: "high" } }],
  effect: "write",
  async plan(input, ctx) {
    return { create: { id: await nextId(ctx.env), ...input } }; // --dry-run stops here
  },
  async apply({ create }, ctx) {
    ctx.log("saving"); // stderr
    return saveTodo(create);
  },
});

// cli.ts
import { createCli } from "@duyquangnvx/agentcli";
export const cli = createCli({
  name: "todo",
  version: "0.1.0",
  commands: { add, issue: { list } },
});

// todo.ts (the bin)
import { cli } from "./cli.js";
await cli.main();
```

A full example lives in [`example/`](https://github.com/duyquangnvx/agentcli/tree/main/example); the files in [`test/`](https://github.com/duyquangnvx/agentcli/tree/main/test) show every behavior below.

## Guides

These ship in the package, so `node_modules/@duyquangnvx/agentcli/` holds the ones for the installed version.

- [Add a command](docs/how-to/add-a-command.md): input, positionals, examples, effect, `env`, `errors`, and registering it in `createCli`.
- [Add a List Command](docs/how-to/add-a-list-command.md): `list: { limit }`, encoding a Cursor, `ctx.page`, and an invalid cursor.
- [Call an API](docs/how-to/call-an-api.md): `ctx.fetch`, `UNAVAILABLE` vs `UNANSWERED`, a cursor holding an API's page token, `ctx.openFile`, and a token from the env file.
- [Test a CLI](docs/how-to/test-a-cli.md): `cli.run` and what it returns, a fake server, stdin, the environment and the env file.
- [Ship a CLI](docs/how-to/ship-a-cli.md): `files` and `publishConfig.registry`, `globalSetup`'s `setup` and `update`, and the Setup Line in the README and the skill.
- [The `agent-friendly-cli` skill](.agents/skills/agent-friendly-cli/SKILL.md): the conventions every agentcli feature serves, for designing or reviewing a CLI.

## What the calling agent gets

| Behavior                   | Detail                                                                                                                                                                                                                        |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| stdout is the data         | When stdout is not a TTY (or with `--json`), a success prints its data alone as one JSON value on stdout, `null` when there is none, so `todo list | jq '.[0].id'` needs no unwrapping. A failure prints nothing on stdout and ends stderr with an Error Line, `{"error":{code,message,hint,details,retryable}}`, so `cli | jq` never mistakes an error for data. The framework's own line, `error`, `next` or `dryRun`, is always the last line of stderr, after every log line. |
| Stable exit codes          | `0` ok, `1` the command failed, `2` the call was wrong and can be retried with fixed arguments or environment, `3` not found, `4` retryable later, `5` permission denied.                                                                    |
| Discovery in one call      | `todo` lists every command, nested ones included, and the environment variables each one reads. `todo add --help` shows flags, environment, defaults and examples. `--schema` returns input/output/env JSON Schema, each command's `effect`, and the error codes it can fail with and their exit codes; root `--schema` adds the framework's own codes. |
| Safe to try                | `write` and `destructive` commands take `--dry-run`, which prints the changes on stdout, ends stderr with `{"dryRun":true}` and changes nothing.                                                                                          |
| Lists are bounded          | A List Command returns at most `--limit` items. When more remain it ends stderr with `{"next":{"cursor":"50","command":"todo list --cursor 50"}}`, the same call with `--cursor` set; on a TTY it reads `more: todo list --cursor 50`. |
| Errors that say what to do | Validation reports every bad flag at once. Unknown commands and flags get a "did you mean". Every usage error has a `hint`.                                                                                                   |
| No shell-quoting traps     | `--input '<json>'`, `--input @file.json` or `--input -` (stdin) passes the whole input as one object. Flags override it.                                                                                                      |
| Token control              | `--fields id,title` keeps only those paths of the result, of each item when it is an array. A path the `output` schema rules out fails with `UNKNOWN_FIELD` before the command runs.                                                                      |
| Environment checked first  | A command's `env` schema is checked before it runs: a missing variable fails with `MISSING_ENV` (an empty value counts as missing), a malformed one with `ENV_INVALID`, both naming every variable and never echoing a value. A variable may also be set in `~/.config/<cli>/.env`; the environment wins ([ADR 0005](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0005-env-file-under-the-environment.md)). |
| Network failures classified | `ctx.fetch` sends each request once under a deadline. What the server did not answer fails as retryable `UNAVAILABLE` when a re-run is safe, or as `UNANSWERED`, exit 1, when a write may have taken effect. Errors name the method and path, never the query. See [ADR 0004](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0004-the-rerun-is-the-retry.md). |
| Never blocks               | No prompts. `--input -` without piped stdin fails with `STDIN_IS_TTY`. `destructive` commands fail with `CONFIRMATION_REQUIRED` until re-run with `--yes` (a dry run needs none).                                             |

Flag syntax: `--key value`, `--key=value`, `--flag` / `--no-flag`, `--tags a,b` or a repeated flag for arrays (`--tags '["a,b"]'` for an item holding a comma), JSON for object fields. Keys are `camelCase` in the schema and `--kebab-case` on the command line.

## What the authoring agent gets

- **One shape to learn.** A command is one `defineCommand` call in one file. The command tree is a plain object passed to `createCli`, so the whole CLI is greppable with no file-system conventions.
- **Nothing to keep in sync.** Flags, types, help text and `--schema` all derive from `input`. Examples are typed input objects that help renders as command lines, so they cannot drift from the schema.
- **Feedback on the first run.** A command without examples is a type error. `createCli` throws one error listing every empty description, undocumented field, example that fails the input schema, positional that is unknown, repeated or unreachable, and flag that collides with a global one. See [ADR 0002](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0002-validate-commands-in-createcli.md).
- **In-process tests.** `await cli.run(["add", "x"], { env, stdin })` returns `{ exitCode, stdout, stderr }` without spawning a process, plus the parsed `data`, `error`, `next` and `dryRun` of a JSON-mode call.
- **Checked results.** When `output` is set, a result that fails it becomes an `OUTPUT_INVALID` error instead of reaching the caller.
- **The effect picks the shape.** `effect: "read"` (the default) defines `run`; `"write"` and `"destructive"` define `plan` and `apply`, and mixing them is a type error. See [ADR 0001](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0001-dry-run-via-plan-apply.md).
- **Lists are declared.** `list: { limit: 50 }` on a `read` command with an array `output` adds `--limit` and `--cursor` to its input. `run` returns the items, or `ctx.page(items, cursor)` when more remain, and the framework writes `next`. `ctx.page` exists only on a List Command. See [ADR 0007](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0007-list-commands.md).
- **HTTP without the traps.** Send requests through `ctx.fetch`; `RunOptions.fetch` fakes the server in tests. `ctx.openFile(path)` returns a `File` for a body or `FormData` part, read as it is sent; a bad path fails as a usage error before anything is sent, so a dry run that opens it in `plan` catches it too.

Throw `new CliError("NOT_FOUND", "No todo with id 9.", { hint: "Run `todo list --all`.", exitCode: ExitCode.notFound })` for expected failures; `retryable` in the error follows from `ExitCode.retryable`. Any other thrown error is reported as `INTERNAL`.

## Design choices

- **stdout holds only data.** Errors, `next` and `dryRun` go to stderr, as its last line in JSON mode and as text on a TTY, so a failed call never hands error text to the next command in a pipe, and `ID=$(cli …)` or `cli > out.json` gets only data. The exit code says whether to read the error. See [ADR 0006](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0006-stdout-only-data.md).
- **Help is plain text, not JSON.** It is cheaper in tokens to read; `--schema` is the structured form.
- **Strict parsing.** Unknown flags and extra positionals are errors, never ignored, so a typo cannot silently change behavior.
- **Only long flags** (plus `-h`). Short aliases add a second spelling for an agent to guess between; a guessed `-y` is an `UNKNOWN_FLAG` error. A negative number is still a value, and `--` passes anything after it as positionals.
- **An unexpected error's stack goes to stderr**, before the Error Line, so a caller still reads the last line while the author can still find the bug.

## Not included

Pagination helpers beyond `next`, NDJSON streaming, config-file fallbacks for flags, shell completion, MCP export and a scaffolding command.

## Develop

```sh
pnpm install
pnpm check          # lint, typecheck, tests, and the packed package in a scratch project
pnpm example add "Buy milk"
pnpm build          # emits dist/
```

The package requires Node 22+ and Zod 4. Developing it needs Node 22.18+, which runs the TypeScript in `example/` and `scripts/` directly.
