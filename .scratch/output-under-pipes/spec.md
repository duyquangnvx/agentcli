# Output under pipes

Status: needs-info

Built by [the kernel spec](../kernel/spec.md), which takes the decided half (Framework Line before data) as input; its tickets here are replaced by the kernel's slices.

The decided half is [ticket 01](issues/01-framework-line-first.md), ready for an agent; the variants wait on the eval.

## Why

Agents often run `cli 2>&1 | head -c N`. Under that call, a log line mixes into the data, `head` can cut off what the framework writes, and a large result on one line cannot be paged by Claude Code's Read, which pages by lines with a 25,000-token cap per call (official docs, 2026-11-17). A bare call is no different: Claude Code's Bash tool shows stdout and stderr merged in time order, as under `2>&1` (stderr probe, map Notes). Sprint 4 of [the completion map](../completion/map.md).

## Decisions

### Framework Line before data

- The Framework Line (`error`, `next`, `dryRun`) stays the last line of stderr and is written before any data on stdout, so `2>&1 | head -c N` and Claude Code's head-only preview of a saved large result always keep it. Under `| tail` it is lost; ADR 0006 records the trade-off. Today `next` lands first by accident; this makes it the contract.
- Everything else the call writes on stderr, `dispose`'s logs included, comes before the Framework Line: the framework writes it and the data after `dispose` ends ([resources](../resources/spec.md)).
- The testkit adds `framework-line-first`: under `2>&1`, the Framework Line comes before the data. A closed stdout or stderr already ends the call quietly ([testkit](../testkit/spec.md)).
- `2>&1 | jq` still fails; it fails with any stderr line. An agent that parses keeps the streams apart.
- ADR 0006, the README and root `--help`'s output contract (`src/output.ts`) say so: today they say only "last line of stderr", and a caller of ztask-cli reported the Framework Line before the result as a bug (`src/cli.ts` writes stderr, then stdout).

### A failure under a pipe without `2>&1`

`cli | head` reports `head`'s exit code, and the Error Line is on stderr, so the agent sees the failure only if the harness shows stderr. The eval's [probe](../eval/spec.md#probe) settles whether Claude Code does; if it does not, the response is decided here.

### To measure with the eval (needs-info)

| Variant | Options | Tasks |
| --- | --- | --- |
| V1. Logs off a TTY | Always on stderr (today), or silent unless `--verbose` | 2, 4, 5 |
| V2. A List Command's result | One-line JSON (today), pretty-printed JSON, NDJSON | 1, 4, 7 |

Each variant other than today's is a throwaway ref beside `main`. Two V1 variants and three V2 variants, 3 tasks each, 5 repeats, with-Skill mode only: 75 runs. The winning variants go into this spec, and an ADR if a variant replaces ADR 0006's "one JSON value on stdout".

NDJSON would also change the testkit's `stdout-json`, `RunResult.data`, ADR 0007's "`output` is an array" and its `OUTPUT_INVALID` length check, and `--fields` projection.

## Out of scope

- TOON or any other token-compressed format: JSON is the only format, and agents read it with `jq` (see the map).
