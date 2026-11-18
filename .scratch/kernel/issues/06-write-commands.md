# 06: write commands and dry run

Status: ready-for-agent

Blocked by: 05

**What to build:** `Shape` `write`: `plan`/`apply`, `--dry-run` gate, the `dryRun: { command }` line, `output` required on `write`, `ctx.fetch` read-only during `plan`. See ADR 0001 and target (Dry run).

- [x] Behaviours: Write commands and dry run, except the Target lines (and the lines below)
- [x] `examples/todo add` and `done` run, and dry-run, on the new kernel
- [x] An `## Unreleased` line in CHANGELOG when a caller or author notices the change
- [x] Deferred from 02, 03 and 04: `--dry-run true` as a switch followed by a value; the `dryRun` sentence of the output contract; `--dry-run` in a write command's "Also:"; `--fields` not checked in a dry run; `--dry-run` on a read command failing before input

`effect: "write"` compiles to `Shape` `write` (`plan`, `apply`) with `effect` beside it, and takes the global `--dry-run`. A dry run renders `dryRun.command` from the input as given, with no global flag, and checks it with the shared round trip before `plan` runs; a rendered word no shell argument carries byte for byte (a NUL or a lone surrogate, checked on the words, so a NUL JSON-escaped inside an object field passes) fails as `INVALID_INPUT` (exit 2), since the caller's input, not the framework's rendering, is what cannot be written. On a dry run `--fields` is not checked and projects the changes. `--dry-run` on a read or List Command is refused by the parser from data on the Compiled command, `refused: [{ flag, code, reason, hint }]`, so it fails as `DRY_RUN_UNSUPPORTED` before input, help never lists it there, and a group answers it as `UNKNOWN_FLAG`. `invoke` runs one runner per `Shape` kind. The rewritten behaviour line (an untyped write with `run` is a `createCli` issue) is recorded in the spec's Author API.

Lines left to later slices, because what they observe arrives there:

- 07: `effect: "destructive"` (until then `createCli` reports it as an unknown effect, so nothing is deleted unconfirmed) and its half of the type-level line; `--confirm <Target>` in `dryRun.command`; the confirmation gates; the destructive dry-run examples in the how-to `test-a-cli.md` and the README's `--yes` lines; `todo remove` and the Skill's `--yes`.
- 08: `ctx.fetch` refusing unsafe methods in `plan` (`UNSAFE_METHOD_IN_PLAN`, a line of the ctx.fetch group), and `UNSAFE_METHOD_IN_PLAN` in root `--schema`; a dry run printing a file from `ctx.openFile` (the `{name, size, type}` printing is tested here with a `File` returned from `plan`). `plan` and `apply` share one Context today; 08 gives `plan` its read-only fetch.
- 09: the `dryRun` line before the data under `2>&1` in a spawned process.
