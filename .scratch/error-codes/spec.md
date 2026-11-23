# Commands declare their error codes

## Why

An agent should know how a command fails before its first call, and which failures a re-run can fix. Today `--schema` publishes input, output and env but no Error Codes, and each throw site picks its own exit code. Item 3 of [the architecture spec](../completion/architecture.md).

## Decisions

### A command's codes

- Optional `errors` on `defineCommand`: `{ NOT_FOUND: { exit: "notFound", description: "No todo has that id." } }`. `exit` is an Exit Class name other than `ok`: `failure`, `usage`, `notFound`, `retryable` or `permission`.
- `--schema` publishes them per command as `errors: { CODE: { exitCode, description } }`, with the number, since that is what a caller branches on. Command help lists them in an `Errors:` section: code, exit code, description.
- `createCli` reports a code that is not UPPER_SNAKE, a missing description, and a code the framework already uses.
- Out of scope: a typed `ctx.fail(code, message)` that takes the exit code from the declaration, and a run-time check that a thrown code was declared.

### The framework's codes

- One table in `errors.ts` holds every code the framework throws (`UNKNOWN_FLAG`, `MISSING_ENV`, `UNANSWERED`, `INTERNAL`, …) with its Exit Class and a one-line description. Throw sites take the exit code from the table, so the table cannot drift from what is thrown.
- Root `--schema` publishes the table once as `errors`, in the same shape as a command's. Commands do not repeat it.

## Out of scope

- Any change to which codes the framework throws or their exit codes.
