# Conformance testkit

Status: ready-for-agent

## Why

`cli.run` tests a command in-process, so it cannot see what only a real process shows: a pipe closed early, stdin closed, the real exit code. `todo list --limit 20000 | head -c 10` crashes today with an unhandled `write EPIPE` stack and exit 1. A testkit that spawns the binary checks the runtime contract from outside, for the example CLI and for any CLI built on agentcli. Sprint 1 of [the completion map](../completion/map.md).

## Decisions

### Interface

- `agentcli/testkit` exports `checkConformance({ command, env?, cwd? }): Promise<{ failures: Failure[] }>`. `command` is the argv prefix that starts the binary, such as `["node", "dist/todo.js"]`. It is not tied to a test runner: an author writes `expect((await checkConformance(...)).failures).toEqual([])`.
- A `Failure` has `check` (a stable id), `argv`, `expected` and `actual`.
- No separate testkit binary.
- The rest of `src/` may not import `src/testkit/`, and `src/testkit/` imports only the public entry and `node:*`, enforced by Biome as for `setup`. `test:pack` imports `agentcli/testkit`.

### Running

- The testkit spawns a real process per call, with `HOME` and `XDG_CONFIG_HOME` set to a fresh temporary folder so the env file of ADR 0005 never supplies an operator's real token. `env` from the caller is added on top.
- It reads the root `--schema` to list commands, their `effect`, `examples`, error codes and List Command limit. A binary whose `--schema` is not agentcli-shaped gets only the generic checks: unknown command, unknown flag, `--help`.
- Examples run by effect: `read` for real; `write` only with `--dry-run`; `destructive` with `--dry-run`, and once without its confirmation flag. The testkit never runs a write for real, so "a dry run writes nothing" stays guaranteed by types and ADR 0001, not checked here.
- An example may fail, such as `NOT_FOUND` on an empty store; a failure that follows the contract passes.

### Checks

| `check` | Passes when |
| --- | --- |
| `stdout-json` | A success prints exactly one JSON value on stdout. |
| `error-line` | A failure prints nothing on stdout, the last stderr line is an Error Line, and the exit code is the Exit Class `--schema` gives its `code`. |
| `undeclared-code` | A failure's `code` is in the command's `errors` or the framework's codes in `--schema`. |
| `usage-exit` | An unknown command and an unknown flag exit 2. |
| `stdin-closed` | A call with stdin closed ends within `STDIN_DEADLINE_MS` (10 s). |
| `pipe-closed` | A call piped into a reader that closes after 1 byte prints no stack and exits 0. |
| `list-limit` | A List Command called with `--limit 1` returns at most one item, and its `next.command` names a command in `--schema`. |
| `destructive-guard` | A `destructive` example without its confirmation flag exits 2. |

Checks for `2>&1` and log lines belong to the output-under-pipes sprint.

### Framework changes

- A closed stdout (EPIPE) ends the process silently with exit 0: the reader has what it wanted.
- `--schema` marks each List Command with `list: { limit }`.

## Out of scope

- A CLI wrapper around `checkConformance`.
- Running a write command for real, or observing state.
- Lint of commands in docs: [docs-lint](../docs-lint/spec.md).
