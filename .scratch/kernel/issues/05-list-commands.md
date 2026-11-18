# 05: List Commands

Status: ready-for-agent

Blocked by: 04

**What to build:** `Shape` `list`: `limit`/`cursor` added through `compile`, `ctx.page`, the limit check, `next: { command, cursor }` rendered by the Command Line module, `list: { limit }` in `--schema`. See ADR 0007, ADR 0012.

- [x] Behaviours: List Commands
- [x] `next` is the Framework Line, written before the data (in-process, through `main`; under `2>&1` in 09)
- [x] An `## Unreleased` line in CHANGELOG when a caller or author notices the change
- [x] Deferred from 02, 03 and 04: `next.command` for a value starting with a dash; `--max`, `--per-page`, `--page-size`, `--count`, `-n` hinting `--limit`; `list: { limit }` in `--schema`; the `next` sentence of the output contract; `--fields` projecting each item of a page and kept in `next.command`
- [x] `examples/todo list` is a List Command (`limit` 50, an offset as its cursor, `INVALID_CURSOR`), so `pnpm example list --limit 1` gives a `next` that runs

Lines left to later slices, because what they observe arrives there:

- 09: "written before the data" in the output contract, and the order of `next` and the data under `2>&1` in a spawned process.
- 10: `next` without `cursor` for a job, `still running: <command>` on a TTY, and `{"next":{"command","cursor"?}}` in the output contract.

`compile` returns the Compiled command or its issues; `createCli` lists the issues of the commands that do not compile first, then the other commands' issues, so every issue still comes at once. A command that does not compile is not validated further. `next` is rendered from the input as given (flags and `--input` merged, before the schema transforms it) plus the cursor, then `--fields` (its paths joined by commas) and `--json` when the call passed it. It is checked to parse back: each field the input holds (for `next`, those the caller gave plus `cursor`; for an example or a `run` hint, the authored input) is read through the field's own schema on both sides and compared, and fields left to their defaults are not compared, so a default computed per call or a coercion such as `--input '{"n":"5"}'` on `z.coerce.number()` never fails it. A cursor that is not a non-empty string (an empty one is rejected too, since it reads as "start over") fails the call as `OUTPUT_INVALID`. Every rendered Command Line (examples, `run` hints, `next`) rejects a value holding NUL, which no shell argument carries. Each Compiled input field is marked `author` or `framework`; validate judges only the author's.
