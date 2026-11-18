# Calling conventions

Status: ready-for-agent

Built by [the kernel spec](../kernel/spec.md), which takes all of it as input; its tickets here are replaced by the kernel's slices.

## Why

Two gaps against the [2026-11-16 draft](../completion/draft-2026-11-16.md). An author states a failure's exit code twice, in the command's `errors` and again at `new CliError(code, msg, { exitCode })`, and the two can disagree. And help, README and error hints advertise `--input '<json>'`, though inline JSON is where shell quoting breaks (ADR 0008's escaping cases). Microsoft measured 4 to 11 times more cost per task for a JSON-only CLI than a flags-only one on Windows PowerShell, but only 1.5x on macOS Bash, the shell Claude Code runs. Sprint 1b of [the completion map](../completion/map.md).

## Decisions

### Failing with a declared code

- There is one way to fail: a `CliError` with a declared code. `UsageError` is dropped; `usage` is just an Exit Class a code can declare.
- A `CliError` takes its Exit Class, and so `retryable`, from the running command's declaration of its code, wherever it is thrown: in the command, a shared helper or a Resource. `CliError` loses its `exitCode` option.
- `ctx.fail(code, message, { hint?, details?, run? })` returns a `CliError` to throw, with `code` typed as a key of the command's `errors`: the typed spelling of the same thing.
- A Resource declares its codes on `defineResource({ errors })`, joined into each using command's `errors` as its `env` is ([resources](../resources/spec.md)).
- A code the command did not declare fails as `INTERNAL`, naming the code, so the author sees it on the first run; the testkit's `internal-error` reports it from outside ([testkit](../testkit/spec.md)).
- `run: { command, input }` is typed by that command's input and rendered by the Command Line module into the hint as `<hint> Run: <command line>`, so a renamed command is a type error rather than a stale hint. A `destructive` command renders with `--dry-run`, so a hint never hands back a ready-to-run destructive call ([target](../target/spec.md)).
- Framework errors keep their own table.

### `--input` never shown inline

- Help's `--input` line reads "Whole input as JSON from @file or - (stdin)". Examples never render `--input`, as today.
- README, how-tos and the hints of `src/input.ts` show `--input @file.json` and `--input -` with a heredoc, never `--input '<json>'`.
- The parser still takes inline JSON, so a call an agent types still works.
- [docs-lint](../docs-lint/spec.md) fails a documented `--input` whose value starts with `{` or `[`.
- Object fields stay JSON flags; ADR 0008's `--tags '["a,b"]'` for an item holding a comma stays, as the one rendering that needs it.

### Compile once

The last ticket, a refactor with no behaviour change: `createCli` compiles each command once into what the framework adds to it, and every module reads that instead of branching on definition fields, so Target, Resources and Job Commands each land in one module. See [the architecture](../completion/architecture.md).

## Out of scope

- Measuring inline JSON in the eval: ADR 0008's escaping cases settle it, and the help change costs nothing if inline JSON turns out cheap.
