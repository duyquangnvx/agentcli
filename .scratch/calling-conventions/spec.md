# Calling conventions

Status: ready-for-agent

## Why

Two gaps against the [2026-11-16 draft](../completion/draft-2026-11-16.md). An author states a failure's exit code twice, in the command's `errors` and again at `new CliError(code, msg, { exitCode })`, and the two can disagree. And help and README advertise `--input '<json>'`, though inline JSON is the costly path for an agent: Microsoft measured 4 to 11 times more per task, mostly shell-escaping mistakes. Sprint 1b of [the completion map](../completion/map.md).

## Decisions

### Failing with a declared code

- `ctx.fail(code, message, { hint?, details? })` returns a `CliError` to throw. `code` is typed as a key of the command's `errors`; its Exit Class, and so `retryable`, come from that declaration.
- `CliError` loses its `exitCode` option. A `CliError` thrown with a code the command did not declare fails as `INTERNAL`, naming the code, so the author sees it on the first run; the testkit's `undeclared-code` reports it from outside.
- `ctx.fail` takes an optional `run: { command, input }`, typed by that command's input and rendered by the Command Line module into the hint, as `next` is, so a renamed command is a type error rather than a stale hint.
- `UsageError` stays for code shared across commands that is not tied to one declaration, with exit 2.
- Framework errors keep their own table.

### No inline JSON in help or docs

- Help's `--input` line reads "Whole input as JSON from @file or - (stdin)". Examples never render `--input`.
- README and how-tos show `--input @file.json` and `--input -` with a heredoc, never `--input '<json>'`.
- The parser still takes inline JSON, so a call an agent types still works.
- [docs-lint](../docs-lint/spec.md) fails a documented `--input` whose value starts with `{` or `[`.
- Object fields stay JSON flags; ADR 0008's `--tags '["a,b"]'` for an item holding a comma stays, as the one rendering that needs it.

## Out of scope

- Measuring inline JSON in the eval: the Microsoft figure and ADR 0008's escaping cases are enough.
