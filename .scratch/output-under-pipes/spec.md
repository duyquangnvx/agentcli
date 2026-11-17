# Output under pipes

Status: needs-info

## Why

Agents often run `cli 2>&1 | head -c N`. Under that call, a log line mixes into the data, `head` can cut off what the framework writes, and a large result on one line cannot be paged by Claude Code's Read, which pages by lines with a 25,000-token cap per call (official docs, 2026-11-17). Sprint 4 of [the completion map](../completion/map.md).

## Decisions

### Framework line before data

- The framework's own line (`error`, `next`, `dryRun`) stays the last line of stderr and is written before any data on stdout, so `2>&1 | head -c N` always keeps it. Today `next` lands first by accident; this makes it the contract.
- The testkit adds `framework-line-first`: under `2>&1`, the framework line comes before the data.
- `2>&1 | jq` still fails; it fails with any stderr line. An agent that parses keeps the streams apart.
- ADR 0006 and the README say so: today they say only "last line of stderr", and a caller of ztask-cli reported the framework line before the result as a bug (`src/cli.ts` writes stderr, then stdout).

### To measure with the eval (needs-info)

| Variant | Options | Tasks |
| --- | --- | --- |
| V1. Logs off a TTY | Always on stderr (today), or silent unless `--verbose` | 2, 4, 5 |
| V2. A List Command's result | One-line JSON (today), pretty-printed JSON, NDJSON | 1, 4, 7 |

Two V1 variants and three V2 variants, 3 tasks each, 5 repeats: 75 runs. The winning variants go into this spec, and an ADR if a variant replaces ADR 0006's "one JSON value on stdout".
