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

## Subpaths

Each builds only on the main entry's public API, and all of them share one copy of the kernel.

- `@duyquangnvx/agentcli/setup`: `globalSetup()` gives a CLI `setup` and `update` commands. An Operator pastes one line, the Setup Line, and gets the CLI installed globally with the npm beside the running Node and each Skill the CLI declares in `~/.agents/skills`, linked from `~/.claude/skills`; `update` upgrades both together. It also exports `setupLineOf(packageDir)` and `skillIssues(packageDir)` for an Author's tests, and the `npm` Resource to replace in them. See [Ship a CLI](docs/how-to/ship-a-cli.md).
- `@duyquangnvx/agentcli/auth`: `oauth()` gives a CLI that calls an API on the Operator's behalf `login`, `logout` and `status` commands and an `auth` Resource that hands API commands the Operator's token. Sign-in is the OAuth device flow in two calls; the Token Set lives in the CLI's config folder, at mode 0600, behind a lock. It was checked against GitHub's device flow with [`examples/github`](https://github.com/duyquangnvx/agentcli/tree/main/examples/github), and is tested against a fake server that follows RFC 8628, RFC 6749, RFC 6750 and RFC 7009. See [Sign in to an API](docs/how-to/sign-in-to-an-api.md).
- `@duyquangnvx/agentcli/testkit`: `checkConformance({ command, skip })` spawns the CLI's binary as a real process for each example and judges the calls against [the runtime contract](docs/contract.md). It runs on POSIX only, since it relies on process groups and signals. See [Check a CLI from outside](docs/how-to/check-conformance.md).

```ts
import { globalSetup } from "@duyquangnvx/agentcli/setup";
import { oauth } from "@duyquangnvx/agentcli/auth";
import { checkConformance } from "@duyquangnvx/agentcli/testkit";
```

## Guides

These ship in the package, so `node_modules/@duyquangnvx/agentcli/` holds the ones for the installed version.

- [Add a command](docs/how-to/add-a-command.md): input, positionals, examples, effect, `env`, `errors`, and registering it in `createCli`.
- [Add a List Command](docs/how-to/add-a-list-command.md): `list: { limit }`, encoding a Cursor, `ctx.page`, and an invalid cursor.
- [Add a long-running command](docs/how-to/add-a-long-running-command.md): a read job with `job: { done }`, a write job returning `ctx.resume`, a failed job as a declared error, `--wait` and `next`, and a fake clock in a test.
- [Call an API](docs/how-to/call-an-api.md): `ctx.fetch`, `UNAVAILABLE` vs `UNANSWERED`, a cursor holding an API's page token, `ctx.openFile`, and a token from the env file.
- [Share a resource between commands](docs/how-to/share-a-resource.md): `defineResource` with `env`, `errors` and `dispose`, a resource using another, `uses` on a command, and `replace` in a test.
- [Sign in to an API](docs/how-to/sign-in-to-an-api.md): `oauth` from `@duyquangnvx/agentcli/auth`, placing `login`, `logout` and `status`, `uses: { auth }`, `ctx.auth.token()` and `ctx.auth.rejected(token)` on a 401, `tokenEnv`, scopes, and what an agent sees at each step of the two-call `login`.
- [Test a CLI](docs/how-to/test-a-cli.md): `cli.run` and what it returns, a fake server, stdin, the environment and the env file.
- [Check a CLI from outside](docs/how-to/check-conformance.md): `checkConformance` from `@duyquangnvx/agentcli/testkit`, its `command`, `skip`, `env` and `cwd`, what each call sees, and what each check judges.
- [Ship a CLI](docs/how-to/ship-a-cli.md): the package's `bin`, `files`, `publishConfig.registry`, Skills and docs folder, `createCli`'s `packageDir`, `setup` and `update` from `@duyquangnvx/agentcli/setup`, writing the Skill, and testing the Setup Line, the Skills and `setup`.

## What the calling agent gets

[The runtime contract](docs/contract.md) lists each promise a caller and an Operator rely on, what shows or guarantees it, and how semver covers it; it ships in the package too.

| Behavior                   | Detail                                                                                                                                                                                                                        |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| stdout is the data         | When stdout is not a TTY (or with `--json`), a success prints its data alone as one JSON value on stdout, `null` when there is none, so `todo list | jq '.[0].id'` needs no unwrapping. A failure prints nothing on stdout and ends stderr with an Error Line, `{"error":{code,message,hint,details,retryable}}`, so `cli | jq` never mistakes an error for data. The framework's own line, `error`, `next` or `dryRun`, is always the last line of stderr, after every log line, and is written before the data, so under `2>&1` it comes first and `2>&1 \| head -c N` keeps it. |
| Stable exit codes          | `0` ok, `1` the command failed, `2` the call was wrong and can be retried with fixed arguments or environment, `3` not found, `4` retryable later, `5` permission denied.                                                                    |
| Discovery in one call      | `todo` lists every command, nested ones included, and the environment variables each one reads. `todo add --help` shows flags, environment, defaults and examples. `--schema` returns input/output/env JSON Schema, each command's `effect`, and the error codes it can fail with and their exit codes; root `--schema` adds the framework's own codes. |
| Safe to try                | `write` and `destructive` commands take `--dry-run`, which prints the changes on stdout, ends stderr with `{"dryRun":{"command":"todo add 'Buy milk'"}}`, the same call without `--dry-run` to run once the changes look right, and changes nothing. For a `destructive` command that call ends in `--confirm <Target>`: `todo remove 3 --confirm 3`.                                                                                          |
| Lists are bounded          | A List Command returns at most `--limit` items. When more remain it ends stderr with `{"next":{"command":"todo list --cursor 50","cursor":"50"}}`, the same call with `--cursor` set; on a TTY it reads `more: todo list --cursor 50`. |
| Jobs are never lost        | A Job Command, such as a deploy, waits until its job is done, up to `--wait` seconds (default and most 600). When the wait ends, or SIGINT or SIGTERM arrives while waiting, it prints the latest status, exits 0 and ends stderr with `{"next":{"command":"acme deploy status d-42"}}`, the call that checks on the job and waits again; on a TTY it reads `still running: acme deploy status d-42`. |
| Errors that say what to do | Validation reports every bad flag at once. Unknown commands and flags get a "did you mean". Every usage error has a `hint`.                                                                                                   |
| No shell-quoting traps     | `--input @file.json`, or `--input -` with the JSON on stdin, such as a heredoc (`todo add --input - <<'EOF'`), passes the whole input as one object. Flags override it.                                                                                                      |
| Token control              | `--fields id,title` keeps only those paths of the result, of each item when it is an array. A path the `output` schema rules out fails with `UNKNOWN_FIELD` before the command runs.                                                                      |
| Environment checked first  | A command's `env` schema is checked before it runs: a missing variable fails with `MISSING_ENV` (an empty value counts as missing), a malformed one with `ENV_INVALID`, both naming every variable and never echoing a value. A variable may also be set in `~/.config/<cli>/.env`; the environment wins ([ADR 0005](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0005-env-file-under-the-environment.md)). |
| Network failures classified | `ctx.fetch` sends each request once under a deadline. What the server did not answer fails as retryable `UNAVAILABLE` when a re-run is safe, or as `UNANSWERED`, exit 1, when a write may have taken effect. Errors name the method and path, never the query. See [ADR 0004](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0004-the-rerun-is-the-retry.md). |
| Cancels cleanly            | SIGINT or SIGTERM aborts `ctx.signal` and every request in flight, which fails as a missed deadline would. No later phase starts: a `plan` that returns after the signal never reaches `apply`. A call whose running phase ends within 2 s keeps its own outcome; past that, its Resources are disposed and it exits 130 for SIGINT or 143 for SIGTERM with no Error Line. A second signal exits at once. A call that had started a job but seen no status yet, the signal landing during `apply` or before the first check ends, exits 130 or 143 with a `CANCELLED` Error Line naming the call that checks on it; once a status was seen, it exits 0 with that status and `next`, as when the wait ends. A closed stdout or stderr, as under `\| head`, is ignored and the call keeps its exit code. |
| Never blocks               | No prompts. `--input -` without piped stdin fails with `STDIN_IS_TTY`. `destructive` commands fail with `CONFIRMATION_REQUIRED` until `--confirm` repeats their Target, and with `CONFIRMATION_MISMATCH` when it names something else (a dry run needs none).                                             |

Flag syntax: `--key value`, `--key=value`, `--flag` / `--no-flag` (but `--confirm` always takes a value, `--confirm true` for a boolean Target), `--tags a,b` or a repeated flag for arrays (`--tags '["a,b"]'` for an item holding a comma), JSON for object fields. Keys are `camelCase` in the schema and `--kebab-case` on the command line.

## What the authoring agent gets

- **One shape to learn.** A command is one `defineCommand` call in one file. The command tree is a plain object passed to `createCli`, so the whole CLI is greppable with no file-system conventions.
- **Nothing to keep in sync.** Flags, types, help text and `--schema` all derive from `input`. Examples are typed input objects that help renders as command lines, so they cannot drift from the schema.
- **Feedback on the first run.** A command without examples is a type error. `createCli` throws one error listing every empty description, undocumented field, example that fails the input schema, positional that is unknown, repeated or unreachable, flag that collides with a global one, input schema that accepts undeclared keys, and docs folder `package.json` declares but does not ship. See [ADR 0002](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0002-validate-commands-in-createcli.md).
- **In-process tests.** `await cli.run(["add", "x"], { env, stdin, fetch, signal, resources, clock })` returns `{ exitCode, stdout, stderr }` without spawning a process, plus the parsed `data`, `error`, `next` and `dryRun` of a JSON-mode call.
- **Checked results.** When `output` is set, a result that fails it becomes an `OUTPUT_INVALID` error instead of reaching the caller.
- **The effect picks the shape.** `effect: "read"` (the default) defines `run`; `"write"` and `"destructive"` define `plan` and `apply` and declare `output`, and mixing them is a type error. See [ADR 0001](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0001-dry-run-via-plan-apply.md).
- **A deletion names what it deletes.** A `destructive` command declares `target: "id"`, the input field holding what it changes, and runs only when the caller repeats it in `--confirm`. Help marks it, shows its examples as dry runs, and no hint or error hands back a confirmed call; only a dry run does. See [ADR 0010](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0010-confirm-names-the-target.md).
- **Lists are declared.** `list: { limit: 50 }` on a `read` command with an array `output` adds `--limit` and `--cursor` to its input. `run` returns the items, or `ctx.page(items, cursor)` when more remain, and the framework writes `next`. `ctx.page` exists only on a List Command. See [ADR 0007](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0007-list-commands.md).
- **Shared clients without leaks.** `defineResource({ env, errors, uses, create, dispose })` builds a client once per call, and `uses: { db }` puts it on `ctx.db`, typed. Its `env` and `errors` join every command that uses it, so `MISSING_ENV`, help and `--schema` stay per command; `dispose` runs in reverse order however the call ends. `cli.run(argv, { resources: [replace(db, fake)] })` swaps it in a test. See [ADR 0011](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0011-resources-declared-per-command.md).
- **HTTP without the traps.** Send requests through `ctx.fetch`; `RunOptions.fetch` fakes the server in tests. `ctx.openFile(path)` returns a `File` for a body or `FormData` part, read as it is sent; a bad path fails as a usage error before anything is sent, so a dry run that opens it in `plan` catches it too.

Declare each expected failure in `errors` with its Exit Class, then `throw ctx.fail("NOT_FOUND", "No todo with id 9.", { hint: "Run `todo list --all`." })`; `ctx.fail` takes only declared codes. A shared helper throws `new CliError(code, message, { hint })`, and the running command's declaration gives it its Exit Class and `retryable`. A code the command does not declare fails as `INTERNAL` naming it, and any other thrown error as `INTERNAL`.

## Design choices

- **stdout holds only data.** Errors, `next` and `dryRun` go to stderr, as its last line in JSON mode and as text on a TTY, so a failed call never hands error text to the next command in a pipe, and `ID=$(cli …)` or `cli > out.json` gets only data. The exit code says whether to read the error. See [ADR 0006](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0006-stdout-only-data.md).
- **Help is plain text, not JSON.** It is cheaper in tokens to read; `--schema` is the structured form.
- **Strict parsing.** Unknown flags and extra positionals are errors, never ignored, so a typo cannot silently change behavior.
- **Only long flags** (plus `-h`). Short aliases add a second spelling for an agent to guess between; a guessed `-y` is an `UNKNOWN_FLAG` error. A negative number is still a value, and `--` passes anything after it as positionals.
- **An unexpected error's stack goes to stderr**, before the Error Line, so a caller still reads the last line while the author can still find the bug.

## Not included

Pagination helpers beyond `next`, NDJSON streaming, config-file fallbacks for flags, shell completion, MCP export and a scaffolding command.

The package requires Node 22+ and Zod 4.
