# 02: A read command end to end

Status: ready-for-agent

Blocked by: 01

**What to build:** `defineCommand` for `read`, `compile` with `Shape` `read`, `validate.ts` tree, positional and example rules, the Command Line parser for flags and positionals, `invoke` steps 2 and 6 for `read`, `errors.ts` (`CliError`, framework table, `classify`), `ctx.fail`, `output.ts` (`Outcome`, Error Line, exit codes), `ctx.log`, TTY `render`. See `../spec.md` (Compiled, One call) and calling-conventions.

- [x] Behaviours: Errors, Error Codes, Exit Classes; Output and Framework Line (except `next`/`dryRun`); Command Line parsing (flags, positionals, arrays, `--`, switches); createCli issues for the tree, positionals, input fields and examples
- [x] `ctx.fail(code)` is typed by the command's `errors`; an undeclared code fails `INTERNAL` naming it
- [x] `examples/todo` runs `list` and `show` on the new kernel
- [x] An `## Unreleased` line in CHANGELOG when a caller or author notices the change

Lines of these groups left to later slices, because what they observe arrives there:

- 03: "did you mean" and synonym hints for flags and commands (`--priorty`, `--format`, `--yes`/`--force`, `--max`), `-h false` and `-h false add`, rendered examples in help and `--schema` (`--tags a --tags b`, `--tags '["a,b","c"]'`, the positional in place), help naming a union of strings `<string>`, root and command `--schema` for Error Codes (per command, and the framework table with the type check that the framework raises only its own codes), command help's "Errors:" section, the default usage hint for a declared `usage` code and for usage errors, a group path with no command printing its help (until then `UNKNOWN_COMMAND` "needs a command"), and `ctx.fail`'s `run` hint option, rendered with the Command Line once help exists.
- 05: `next.command` for a value starting with a dash.
- 06: `--dry-run true` as a switch followed by a value.
- 04: `INVALID_INPUT` naming every bad flag with `details.issues`, and defaults applied, which this slice implements but leaves to the Input group's tests.
