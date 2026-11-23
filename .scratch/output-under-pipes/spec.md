# Output under pipes

Status: resolved

The decided half, Framework Line before data, is built by [the kernel spec](../kernel/spec.md) ([ticket 01](issues/01-framework-line-first.md), resolved). The variants were grilled on 2026-11-20, after the eval's first baseline, and are measured by tickets 02 to 05.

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

Nothing changes. The probe ([2026-11-20](../../packages/eval/results/2026-11-20-probe.md), Claude Code 2.1.329) shows Claude Code's Bash tool result holds stderr under `| head` too, so the agent sees the Error Line; only the exit code is the pipeline's. Re-run the probe when Claude Code changes.

### Variants to measure

| Variant | Ref | Options against today | Tasks |
| --- | --- | --- | --- |
| V1. Logs off a TTY | `variant/v1-silent-logs` | Off a TTY, `ctx.log` writes nothing unless the global `--verbose` is given; on a TTY, as today. Framework Lines are always written. | 2, 4, 5 |
| V2. A List Command's result | `variant/v2-pretty` | The array indented by 2 spaces (`JSON.stringify(data, null, 2)`); other commands stay one line. | 1, 4, 7 |
| V2. A List Command's result | `variant/v2-ndjson` | One item per line, nothing for an empty page; `next` and its cursor stay on stderr; other commands stay one line. | 1, 4, 7 |

- Today is the `dev` ref, run in the same batch so every variant is compared against it on the same model and day.
- Each variant is a local branch from `dev`, never pushed or merged, deleted once the decision is recorded. It changes the kernel only as far as its behaviour needs, with no tests or docs beyond one rule: a sentence in the example Skill or root `--help`'s output contract that the variant makes false is corrected (NDJSON: a List Command prints one JSON item per line; V1: `--verbose` appears in `--help`). The testkit, `RunResult.data` and `--fields` change only if NDJSON wins.
- Two batches, with-Skill mode only, 5 repeats: V1 is `--ref dev --ref variant/v1-silent-logs --task 2 --task 4 --task 5`, 30 runs; V2 is `--ref dev --ref variant/v2-pretty --ref variant/v2-ndjson --task 1 --task 4 --task 7`, 45 runs. The baseline passed these tasks 5/5 with the Skill, so calls and tokens decide, not completion.
- **A variant wins** when its report says it beats `dev` on tokens or calls in at least 2 of its 3 tasks and no task's completion drops. Otherwise today's output stays. A winner is written into this spec, with an ADR if it changes ADR 0006's "one JSON value on stdout" or ADR 0007's array `output`; NDJSON would also change the testkit's `stdout-json`, `RunResult.data`, ADR 0007's `OUTPUT_INVALID` length check and `--fields` projection.

### Verdict (2026-11-20)

No variant wins; today's output stays: logs on stderr off a TTY, and a List Command's result as one-line JSON. ADRs 0006 and 0007 stand.

- V1 ([report](../../packages/eval/results/2026-11-20-dev-variant_v1-silent-logs.md)): `dev` beats silent logs on tokens in tasks 2 and 5, and task 4 overlaps; calls are equal. One short log line saves less than the `--verbose` line adds to `--help`.
- V2 ([report](../../packages/eval/results/2026-11-20-dev-variant_v2-pretty-variant_v2-ndjson.md)): every range overlaps `dev`'s in tasks 1, 4 and 7, and both variants lean worse in task 7 (5–9 calls against 3–7).
- Every run passed (75/75), so completion cannot tell them apart either.

### Tickets

| # | Ticket | Blocked by |
| --- | --- | --- |
| 02 | [V1 silent-logs branch](issues/02-v1-silent-logs-branch.md) | — |
| 03 | [V2 pretty branch](issues/03-v2-pretty-branch.md) | — |
| 04 | [V2 NDJSON branch](issues/04-v2-ndjson-branch.md) | — |
| 05 | [Run the variants](issues/05-run-the-variants.md) | 02, 03, 04, the Maintainer's go-ahead |

## Out of scope

- TOON or any other token-compressed format: JSON is the only format, and agents read it with `jq` (see the map).
