# 01: `ctx.fail` takes its exit code from the declaration

Status: ready-for-agent

**What to build:** `ctx.fail(code, message, options)` typed by the command's `errors`, with the Exit Class from the declaration; `CliError` without `exitCode`; an undeclared code failing as `INTERNAL`. The example and how-tos switch to `ctx.fail`. See `../spec.md`.

**Blocked by:** None

- [ ] `throw ctx.fail("NOT_FOUND", "No todo with id 9.")` in a command declaring `NOT_FOUND` as `not found` exits 3 with `retryable: false`
- [ ] `ctx.fail("NOPE", ...)` is a type error in a command not declaring it
- [ ] `new CliError("NOPE", ...)` thrown from a command that does not declare it fails `INTERNAL` naming `NOPE`
- [ ] `exitCode` on `CliError` options is a type error
- [ ] `ctx.fail("AUTH_REQUIRED", msg, { run: { command: login, input: {} } })` renders `todo login` in the hint; a wrong input for `login` is a type error
- [ ] A `**Breaking:**` line in CHANGELOG
