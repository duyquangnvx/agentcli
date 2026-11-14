# agentcli

A TypeScript framework for CLIs that coding agents write and agents call. One Zod schema per command drives parsing, validation, help, JSON Schema and types.

```ts
// commands/add.ts
import { z } from "zod";
import { defineCommand } from "agentcli";

export const add = defineCommand({
  description: "Create a todo and return it with its new id.",
  input: z.object({
    title: z.string().min(1).describe("What needs doing"),
    priority: z.enum(["low", "medium", "high"]).default("medium").describe("Urgency"),
  }),
  output: Todo,
  positionals: ["title"],
  examples: [{ input: { title: "Buy milk", priority: "high" } }],
  async run(input, ctx) {
    ctx.log("saving"); // stderr
    return createTodo(input);
  },
});

// todo.ts
import { createCli } from "agentcli";
export const cli = createCli({ name: "todo", version: "0.1.0", commands: { add, issue: { list } } });
await cli.main();
```

A full example lives in [`example/`](example); [`test/cli.test.ts`](test/cli.test.ts) shows every behavior below.

## What the calling agent gets

| Behavior | Detail |
| --- | --- |
| One parseable channel | When stdout is not a TTY (or with `--json`), stdout is exactly one JSON line: `{"ok":true,"data":…}` or `{"ok":false,"error":{code,message,hint,details}}`. Logs go to stderr. |
| Stable exit codes | `0` ok, `1` the command failed, `2` the call was wrong and can be retried with fixed arguments. |
| Discovery in one call | `todo` lists every command, nested ones included. `todo add --help` shows flags, defaults and examples. `--schema` returns input/output JSON Schema for one command or all. |
| Errors that say what to do | Validation reports every bad flag at once. Unknown commands and flags get a "did you mean". Every usage error has a `hint`. |
| No shell-quoting traps | `--input '<json>'`, `--input @file.json` or `--input -` (stdin) passes the whole input as one object. Flags override it. |
| Token control | `--fields todos.id,total` keeps only those paths of the result. |
| Never blocks | No prompts. Commands marked `destructive` fail with `CONFIRMATION_REQUIRED` until re-run with `--yes`. |

Flag syntax: `--key value`, `--key=value`, `--flag` / `--no-flag`, repeat a flag for arrays, JSON for object fields. Keys are `camelCase` in the schema and `--kebab-case` on the command line.

## What the authoring agent gets

- **One shape to learn.** A command is one `defineCommand` call in one file. The command tree is a plain object passed to `createCli`, so the whole CLI is greppable with no file-system conventions.
- **Nothing to keep in sync.** Flags, types, help text and `--schema` all derive from `input`. Examples are typed input objects that help renders as command lines, so they cannot drift from the schema.
- **A feedback loop.** `cli.lint()` reports missing descriptions, undocumented fields, missing or invalid examples, bad positionals and flags that collide with global ones. Assert it is empty in a test.
- **In-process tests.** `await cli.run(["add", "x"], { env, stdin })` returns `{ exitCode, stdout, stderr, envelope }` without spawning a process.
- **Checked results.** When `output` is set, a result that fails it becomes an `OUTPUT_INVALID` error instead of reaching the caller.

Throw `new CliError("NOT_FOUND", "No todo with id 9.", { hint: "Run `todo list --all`." })` for expected failures. Any other thrown error is reported as `INTERNAL`.

## Design choices

- **Errors go to stdout in JSON mode**, so the caller parses one stream and branches on `ok`. On a TTY they go to stderr as text.
- **Help is plain text, not JSON.** It is cheaper in tokens to read; `--schema` is the structured form.
- **Strict parsing.** Unknown flags and extra positionals are errors, never ignored, so a typo cannot silently change behavior.
- **Only long flags** (plus `-h`). Short aliases add a second spelling for an agent to guess between.

## Not included

Dry-run, pagination helpers, shell completion, MCP export and a scaffolding command.

## Develop

```sh
npm install
npm test            # node:test via tsx
npm run example -- add "Buy milk"
npm run build       # emits dist/
```

Requires Node 20+ and Zod 4.
