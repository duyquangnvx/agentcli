# Conformance testkit

Status: ready-for-agent

Built by [the testkit package spec](../testkit-package/spec.md), which ports it onto the rewritten kernel as `@duyquangnvx/agentcli-testkit` and records where the port departs from it.

## Why

`cli.run` tests a command in-process, so it cannot see what only a real process shows: a pipe closed early, stdin closed, the real exit code. `todo list --limit 20000 | head -c 10` crashes today with an unhandled `write EPIPE` stack and exit 1. A testkit that spawns the binary checks the runtime contract from outside, for the example CLI and for any CLI built on agentcli. Sprint 1 of [the completion map](../completion/map.md).

## Decisions

### Interface

- `agentcli/testkit` exports `checkConformance({ command, env?, cwd? }): Promise<{ ran: CheckId[]; failures: Failure[] }>`. `command` is the argv prefix that starts the binary, used verbatim, so a script path in it is absolute: `["node", fileURLToPath(new URL("../dist/todo.js", import.meta.url))]`, or a bare name on `PATH` such as `["todo"]`. It is not tied to a test runner: an author writes `expect((await checkConformance(...)).failures).toEqual([])`.
- `ran` lists each check that judged at least one call, so a check with nothing to run (no List Command, no `destructive` command) is visible by its absence.
- `Failure` carries `check`, `argv: string[]`, `expected: string` and `actual: string`. [docs-lint](../docs-lint/spec.md) widens it to a tagged union on `check` when `checkDocs` lands; until then it has one shape.
- Import boundary, enforced by Biome as for `setup`: the rest of `src/` may not import `src/testkit/`. `checkConformance` is black-box: it imports only the public entry, `zod` (to validate `--schema` output, which is external input) and `node:*`. Only `src/testkit/docs.ts` (`checkDocs`) may import `src/command-line.ts` and what it needs to read a Cli's definition. `test:pack` imports `agentcli/testkit` to prove the subpath ships and type-checks; the example's conformance test runs in `pnpm check` on the source, `["node", "example/todo.ts"]`, with no build.

### Running

- The testkit spawns a real process per call, `detached: true` so nothing it runs reaches the test runner's terminal. Its environment is only `PATH`, `HOME` and `XDG_CONFIG_HOME` set to a fresh temporary folder, plus the caller's `env`; nothing else from the parent's environment reaches it, so neither the env file of ADR 0005 nor an exported variable supplies an operator's real token.
- `cwd` defaults to that temporary folder.
- Stdin is empty and closed (EOF), except in `stdin-closed`. Every call is killed after `CALL_DEADLINE_MS` (10 s), unless its check sets another (such as long-jobs' `job-wait`): SIGTERM to its process group, SIGKILL after `KILL_GRACE_MS` (5 s), which exceeds `ABORT_GRACE_MS` plus `DISPOSE_GRACE_MS` ([resources](../resources/spec.md), 2 s each) so a call can exit 143 on its own first. A killed call fails `deadline`, and no other check judges it, except `stdin-closed`, which fails instead since a hang is what it looks for.
- It reads the root `--schema` to list commands, their `effect`, `examples`, error codes and List Command limit. Each example in `--schema` carries `argv: string[]` (the words after the CLI name) beside its shell-quoted line, so the testkit needs no shell parser. A binary whose `--schema` is not agentcli-shaped gets only the generic checks: `help` and `usage-exit`.
- Each example runs once under the default conditions, and every check that reads output (`stdout-json`, `error-line`, `internal-error`, `undeclared-code`, `no-ansi`) judges that one call. Checks that need other conditions (`stdin-closed`, `pipe-closed`, `list-limit`, `destructive-guard`) make their own calls.
- Examples run by effect: `read` for real; `write` only with `--dry-run`; `destructive` with `--dry-run`, and once with no confirmation flag for `destructive-guard`. The testkit never runs a write for real, so "a dry run writes nothing" stays guaranteed by types and ADR 0001, not checked here.
- The testkit adds only `--dry-run`, `--limit 1` (in `list-limit`) and `--wait 0` (to an example of a Job Command, once [long-jobs](../long-jobs/spec.md) lands, so no call waits out `DEFAULT_WAIT_S`). It never adds a confirmation flag.
- An example may fail, such as `NOT_FOUND` on an empty store; a failure that follows the contract passes.

### Checks

| `check` | Passes when |
| --- | --- |
| `deadline` | Every call ends within its deadline. |
| `help` | `--help` exits 0 and prints something on stdout. |
| `stdout-json` | A successful example prints exactly one JSON value on stdout. |
| `error-line` | A failure prints nothing on stdout, the last stderr line is an Error Line, and the exit code is the Exit Class `--schema` gives its `code`. |
| `internal-error` | No example ends in a framework failure-class code: `INTERNAL`, `OUTPUT_INVALID`, `UNSAFE_METHOD_IN_PLAN`. An example that crashes is a bug whatever its code. |
| `undeclared-code` | A failure's `code` is in the command's `errors` or the framework's codes in `--schema`. An agentcli binary reports an undeclared code as `INTERNAL` ([calling-conventions](../calling-conventions/spec.md)); this check serves binaries not built with agentcli. |
| `no-ansi` | No example prints an ANSI escape on stdout or stderr when piped. |
| `usage-exit` | An unknown command and an unknown flag exit 2. |
| `stdin-closed` | Every example, run with stdin an open pipe the parent never writes, ends within `CALL_DEADLINE_MS`. |
| `pipe-closed` | Every `read` example, with the parent's read end of its stdout closed right after spawn (before the child writes), prints no stack on stderr and exits with the code it has with both pipes open; and exits with that code with stderr closed the same way. |
| `list-limit` | A List Command's first example plus `--limit 1` returns at most one item, and the command path in its `next.command` is a command in `--schema`. |
| `destructive-guard` | A `destructive` example with no confirmation flag, without `--dry-run`, without the caller's `env` and in the temporary folder, exits 2 with `CONFIRMATION_REQUIRED`. |

`destructive-guard` runs an example that carries no confirmation flag: from this sprint `render` adds none, and examples never carry one. It never derives a confirmed call from an example; [target](../target/spec.md) adds the check that the dry run's `dryRun` line carries `--confirm`, and that line is never run. Run without the caller's `env` and in the temporary folder, a broken guard fails on missing configuration or touches only that folder, never the caller's state.

`list-limit` passes vacuously on a store with one item or none; the example's conformance test passes a `TODO_FILE` fixture with more than one open item.

Checks for `2>&1` belong to the [output-under-pipes](../output-under-pipes/spec.md) sprint.

### Framework changes

- A write to a closed stdout or stderr (EPIPE) is dropped silently, and the call exits with its own code: 0 for a success, whose reader has what it wanted, and the failure's Exit Class for a failure, so `set -o pipefail` still sees it. Under `2>&1 | head -c N` the first write to fail is on stderr.
- `--schema` marks each List Command with `list: { limit }`, and publishes each example as `{ line, argv }` in place of the bare line.
- The Command Line's `render` no longer adds `--yes`, so no example, `next` or hint carries a confirmation flag.

## Out of scope

- A CLI wrapper or separate binary around `checkConformance`.
- Running a write command for real, or observing state.
- Lint of commands in docs: [docs-lint](../docs-lint/spec.md).
