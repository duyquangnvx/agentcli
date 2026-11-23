# 01: A failure takes its exit code from the declaration

Status: resolved

Replaced by [the kernel spec](../../kernel/spec.md)'s slices, which built it.

**What to build:** `ctx.fail(code, message, options)` typed by the command's `errors`; `CliError` without `exitCode`, taking its Exit Class from the running command's declaration wherever it is thrown; an undeclared code failing as `INTERNAL`; `UsageError` removed. The example, `src/setup/` (`SETUP_ERRORS` and its `exitCode` repeats), README and how-tos switch over; `findTodo` keeps `new CliError("NOT_FOUND", …)`. See `../spec.md`.

**Blocked by:** testkit 05

- [ ] `throw ctx.fail("NOT_FOUND", "No todo with id 9.")` in a command declaring `NOT_FOUND` as `not found` exits 3 with `retryable: false`
- [ ] `new CliError("NOT_FOUND", …)` thrown from a helper outside the command exits 3 the same way
- [ ] `ctx.fail("NOPE", ...)` is a type error in a command not declaring it
- [ ] `new CliError("NOPE", ...)` thrown from a command that does not declare it fails `INTERNAL` naming `NOPE`, and `checkConformance` on a fixture CLI doing so fails `internal-error`
- [ ] `exitCode` on `CliError` options is a type error, and `UsageError` is no longer exported
- [ ] In a fixture CLI with a `login` command, `ctx.fail("AUTH_REQUIRED", msg, { hint: "Sign in first.", run: { command: login, input: {} } })` gives the hint `Sign in first. Run: todo login`; a wrong input for `login` is a type error
- [ ] `run` naming a `destructive` command renders it with `--dry-run` and no confirmation flag
- [ ] A `**Breaking:**` line in CHANGELOG
