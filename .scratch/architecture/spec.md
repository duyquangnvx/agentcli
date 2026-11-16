# Architecture for the roadmap

Status: needs-triage

Where each item of [the roadmap](../roadmap/map.md) lands in the code, after a grilling session settled its design. Vocabulary is the `codebase-design` skill's: module, interface, seam, adapter, depth. Terms are in [GLOSSARY.md](../../GLOSSARY.md); the why behind items 1 and 2 is in [ADR 0006](../../docs/adr/0006-stdout-only-data.md) and [ADR 0007](../../docs/adr/0007-list-commands.md).

## Layout

The current layout stays: `src/` is flat, about 2,000 lines in 16 modules, and the modules the roadmap touches are deep. Each item lands mostly in one module.

Rule: a folder exists where an import boundary exists. Two are added, each by the item that needs it:

- `src/setup/`, the entry `agentcli/setup`, which may import only `../index.ts` (item 4).
- `docs/how-to/`, shipped in the package with the `agent-friendly-cli` skill (item 5).

### Considered: `src/core/`, or domain / port / adapter folders

Rejected for now.

- `src/core/` names a split with nothing on the other side. `src/setup/` is the only non-core code, and its boundary is one Biome rule on a flat layout.
- The domain is small: Command, Effect, Exit Class and Truncation, about a hundred lines in `command.ts` and `errors.ts`. Most of the code translates argv to input and results to output, and that translation is the product. Folders by layer would spread one feature, such as `--limit`, across `domain/`, `ports/` and `adapters/`, and lose locality.
- The real seams are already ports with two adapters each: `Io`, `fetch`, `stdin`, `env`, `envFile`, passed as parameters. A port per one-adapter dependency would be a hypothetical seam.

Revisit when a second transport for the same Command is real, such as MCP export (today under README's "Not included"). Then split into a transport-free core (`command.ts`, `invoke.ts`), `cli/` (argv, help, output, `--schema`) and `mcp/`. The one leak to fix at that point: `invoke` renders `next.command` through `commandLineOf`, which only the CLI transport should know; `invoke` would return the cursor and each transport would show it.

## Today: one call through the modules

```
main() / run()            cli.ts          process or in-memory Io, RunOptions
  │ wantsJson, resolve      command-line.ts walk the Command Tree, pick the mode
  │ CommandLine.parse       command-line.ts argv → globals + raw values
  │ reply                   cli.ts          --version / --schema / --help / --fields check
  │   ├─ help, describe     help.ts         text help, --schema description
  │   └─ invoke             invoke.ts       gates → input → env → ctx → run | plan/apply → conform → next
  │        ├─ collectInput  input.ts        --input JSON/@file/stdin merged with flags
  │        ├─ readEnv       env.ts          env schema, ~/.config/<cli>/.env
  │        └─ ctx           fetch.ts, files.ts
  └─ toOutput               output.ts       Result → stdout/stderr lines + exit code
createCli()                 validate.ts     authoring checks, throw once
```

| Module | Interface | Depth note |
| --- | --- | --- |
| `command.ts` | `defineCommand`, `CommandDef`, `Context` | The author's whole surface. Every item that adds a declaration adds a field here. |
| `command-line.ts` | `resolve`, `commandLineOf(cmd).parse/show/usage`, `GLOBAL_FLAGS` | Deep; holds the `parse(render(x)) == x` invariant. |
| `invoke.ts` | `invoke(call, runtime) → Outcome` | The call lifecycle. Assembles `ctx` inline. |
| `output.ts` | `toOutput(result, mode) → Output`, `OUTPUT_CONTRACT` | The only module that knows the printed shape; help reads the contract from it. |
| `help.ts` | `commandHelp`, `groupHelp`, `describe` | Two readers, one source: help text and `--schema`. |
| `validate.ts` | `validateCommands(tree)` | Every authoring rule, reported at once (ADR 0002). |
| `fetch.ts`, `files.ts`, `env.ts` | `createFetch`, `openFile`, `readEnv` | The context capabilities that touch the world. |

Real seams today, each with two adapters: `Io` (process vs buffers), `RunOptions.fetch` (global vs fake server), `stdin`, `env`, `envFile`. Tests cross them through `cli.run`, never past them.

## Item 1: stdout holds only data (ADR 0006)

Lands in `output.ts`.

- JSON mode: stdout is exactly one JSON value, the data or `null`. The framework's own stderr line comes last, at most one per call, a one-key JSON object: `{"error":{code,message,hint,details,retryable}}`, `{"next":{cursor,command}}` or `{"dryRun":true}`. TTY mode keeps today's text (`error [CODE]: …`, `more: …`, `dry run: …`).
- `output.ts`: the `Envelope` type goes; `OUTPUT_CONTRACT` is rewritten, and help picks it up.
- `cli.ts`: `RunResult` becomes `{ exitCode, stdout, stderr, data?, error?, next?, dryRun? }`, parsed for the caller.
- README ("One parseable channel", "Errors go to stdout"), `scripts/test-pack.ts` (its expected string), most tests.

## Item 2: List Commands (ADR 0007)

A new module `src/list.ts`, reached from `defineCommand`.

- `list: { limit: 50 }` on `defineCommand` extends `input` with `limit` (that default, no upper bound) and an optional `cursor` string. They are ordinary fields from there: parsing, help, `--schema` and the Command Line round-trip need no change.
- `run` returns the items, or `ctx.page(items, nextCursor)` when more remain. `ctx.page` exists only on a List Command's context. `ctx.truncated` and the `Truncated` class go.
- `invoke.ts`: more items than `limit` is `OUTPUT_INVALID`; `next` is built from the input with the new cursor, rendered by `commandLineOf(...).show`.
- `validate.ts`: a List Command is `read`, its `output` is an array, and it does not declare `limit` or `cursor` itself.
- `--fields` already projects arrays element-wise (`project` in `util.ts`, `checkFields` through `items`), so it needs no change.
- `example/commands/list.ts` becomes a List Command: an array of todos, a cursor in place of `offset`, no `total`.

## Item 3: commands declare their error codes

- `command.ts`: optional `errors: { NOT_FOUND: { exit: "notFound", description: "…" } }`, each code with its Exit Class.
- `errors.ts`: one table of the framework's own codes with their Exit Classes, published once at the root of `--schema`.
- `help.ts`: `describe` publishes each command's codes; `commandHelp` lists them.
- `validate.ts`: codes are UPPER_SNAKE, each has a description, none reuses a framework code.
- Later: a typed `ctx.fail(code, message)` that picks the exit code from the declaration, and a run-time check that a thrown code was declared.

## Item 4: `agentcli/setup`

Waits for a named CLI that will ship it; Global install first.

```
src/setup/
  index.ts      export { globalSetup }
  global.ts     globalSetup({ manifest, skillDir, npm?, home? }) → Command (effect: write)
  npm.ts        the real npm runner; tests pass a fake
```

- `plan` returns `{ install: "<pkg>@latest", copy: [{ from, to }] }`; `apply` runs it, so `--dry-run` comes from ADR 0001.
- The seam is the `npm` runner and `home`, real and fake. No `ctx.spawn` or `ctx.files` in core.
- `biome.jsonc`: `src/setup/**` imports only `../index.ts`; the rest of `src/` never imports `./setup/`.
- `package.json` adds `"./setup"` to `exports`. `test-pack.ts` imports `agentcli/setup`, so a broken subpath fails `pnpm check`.
- `skillDir` is resolved by the consumer CLI with `import.meta.dirname`.
- Dependency install (`skill install`) is a second file when a real CLI needs it.

## Item 5: docs inside the package

```
docs/
  adr/          not shipped
  agents/       not shipped
  how-to/       shipped
    add-a-command.md        input, effect, plan/apply, examples, env
    add-a-list-command.md   list, cursor, ctx.page
    call-an-api.md          ctx.fetch, UNANSWERED, openFile, env file
    test-a-cli.md           cli.run, a fake fetch, stdin
```

- `package.json` `files` adds `docs/how-to` and `.agents/skills/agent-friendly-cli` (`npm pack` ships a dot-folder that `files` lists). npm ships `README.md` on its own.
- README keeps the output contract and exit codes and links to the how-tos with relative paths, which resolve on GitHub and in `node_modules/agentcli/`. Each how-to links to `example/` and to ADRs instead of copying them.

## Item 6: later

Each is a context capability and follows the `fetch` pattern: one module, a `Runtime` field when it touches the world, a line in `invoke`'s `ctx`. When a third capability arrives, move the `ctx` assembly into `context.ts` (`contextFor(command, runtime)`). Not before.

## Order

1. Housekeeping from the roadmap: set the finished issues to `resolved`.
2. Item 1. It changes the printed contract every later item writes into.
3. Items 2 and 3, independent of each other.
4. Item 5 before the first release; its how-tos describe items 1–3 as built.
5. Item 4 once a CLI is named.

When this spec is approved, each item becomes its own `.scratch/<feature>/spec.md` with tickets, and the "Today" section moves to `docs/architecture.md` as the current-state map.
