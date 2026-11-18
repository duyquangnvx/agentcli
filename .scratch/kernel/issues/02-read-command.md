# 02: A read command end to end

Status: ready-for-agent

Blocked by: 01

**What to build:** `defineCommand` for `read`, `compile` with `Shape` `read`, `validate.ts` tree, positional and example rules, the Command Line parser for flags and positionals, `invoke` steps 2 and 6 for `read`, `errors.ts` (`CliError`, framework table, `classify`), `ctx.fail`, `output.ts` (`Outcome`, Error Line, exit codes), `ctx.log`, TTY `render`. See `../spec.md` (Compiled, One call) and calling-conventions.

- [ ] Behaviours: Errors, Error Codes, Exit Classes; Output and Framework Line (except `next`/`dryRun`); Command Line parsing (flags, positionals, arrays, `--`, switches); createCli issues for the tree, positionals, input fields and examples
- [ ] `ctx.fail(code)` is typed by the command's `errors`; an undeclared code fails `INTERNAL` naming it
- [ ] `examples/todo` runs `list` and `show` on the new kernel
- [ ] An `## Unreleased` line in CHANGELOG when a caller or author notices the change
