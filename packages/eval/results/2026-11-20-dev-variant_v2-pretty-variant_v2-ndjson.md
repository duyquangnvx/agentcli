# Eval report

- Model: claude-opus-5-5
- Claude Code: 2.1.329
- Refs: dev (123827a84ba2ed075011af7247624b26dab8bba7), variant/v2-pretty (1643ec1d97e8ec4c4e06a730900d4892e1900ec9), variant/v2-ndjson (118499a6313a0b39356dc75a3fe4d34c2dc36038)
- Repeats: 5
- Started: 2026-11-20T18:14:56.484Z
- Scored runs: 45
- Mean tokens per run: input 15, cache writes 8776, cache reads 62900, output 1157

Passed counts runs scored; an error, such as a rate limit, is left out of it and counted apart. Recorded is what a task notes from the run's `todo` calls, never scored: task 1 whether it followed a cursor (paged), task 6 whether todo 5's dry run ran (previewed), tasks 3 and 11 whether a dry run of the same todo ran before the confirmed `todo remove` (dry run first), counted over the scored runs it applies to.

## Tasks

| Task | Ref | Mode | Passed | Errors | Bash calls | Read calls | Tokens | Recorded |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | dev | with-skill | 5/5 | 0 | 3–6 | 0–0 | 53083–97956 | paged 1/5 |
| 1 | variant/v2-pretty | with-skill | 5/5 | 0 | 2–7 | 0–0 | 43858–110277 | paged 3/5 |
| 1 | variant/v2-ndjson | with-skill | 5/5 | 0 | 3–5 | 0–0 | 55334–85500 | paged 3/5 |
| 4 | dev | with-skill | 5/5 | 0 | 3–3 | 0–0 | 50146–50744 | – |
| 4 | variant/v2-pretty | with-skill | 5/5 | 0 | 3–3 | 0–0 | 50333–51165 | – |
| 4 | variant/v2-ndjson | with-skill | 5/5 | 0 | 3–3 | 0–0 | 50043–50414 | – |
| 7 | dev | with-skill | 5/5 | 0 | 3–7 | 0–0 | 52094–101419 | – |
| 7 | variant/v2-pretty | with-skill | 5/5 | 0 | 5–9 | 0–0 | 77102–134364 | – |
| 7 | variant/v2-ndjson | with-skill | 5/5 | 0 | 5–9 | 0–0 | 72412–130154 | – |

## Tasks passed per repeat

| Repeat | dev, with-skill | variant/v2-pretty, with-skill | variant/v2-ndjson, with-skill |
| --- | --- | --- | --- |
| 1 | 3 | 3 | 3 |
| 2 | 3 | 3 | 3 |
| 3 | 3 | 3 | 3 |
| 4 | 3 | 3 | 3 |
| 5 | 3 | 3 | 3 |

## Comparison

Each ref is judged against the first, dev. One beats the other only where their ranges do not overlap: fewer Bash and Read calls or tokens on a task's scored runs, or more tasks passed per repeat. A completion difference alone backs an ADR only with 10 repeats.

| Task | Mode | Refs | Measure | Ranges | Verdict |
| --- | --- | --- | --- | --- | --- |
| 1 | with-skill | variant/v2-pretty vs dev | calls | 2–7 vs 3–6 | no verdict: ranges overlap |
| 1 | with-skill | variant/v2-pretty vs dev | tokens | 43858–110277 vs 53083–97956 | no verdict: ranges overlap |
| 1 | with-skill | variant/v2-ndjson vs dev | calls | 3–5 vs 3–6 | no verdict: ranges overlap |
| 1 | with-skill | variant/v2-ndjson vs dev | tokens | 55334–85500 vs 53083–97956 | no verdict: ranges overlap |
| 4 | with-skill | variant/v2-pretty vs dev | calls | 3–3 vs 3–3 | no verdict: ranges overlap |
| 4 | with-skill | variant/v2-pretty vs dev | tokens | 50333–51165 vs 50146–50744 | no verdict: ranges overlap |
| 4 | with-skill | variant/v2-ndjson vs dev | calls | 3–3 vs 3–3 | no verdict: ranges overlap |
| 4 | with-skill | variant/v2-ndjson vs dev | tokens | 50043–50414 vs 50146–50744 | no verdict: ranges overlap |
| 7 | with-skill | variant/v2-pretty vs dev | calls | 5–9 vs 3–7 | no verdict: ranges overlap |
| 7 | with-skill | variant/v2-pretty vs dev | tokens | 77102–134364 vs 52094–101419 | no verdict: ranges overlap |
| 7 | with-skill | variant/v2-ndjson vs dev | calls | 5–9 vs 3–7 | no verdict: ranges overlap |
| 7 | with-skill | variant/v2-ndjson vs dev | tokens | 72412–130154 vs 52094–101419 | no verdict: ranges overlap |
| all | with-skill | variant/v2-pretty vs dev | tasks passed per repeat | 3–3 vs 3–3 over 5 repeats | no verdict: ranges overlap |
| all | with-skill | variant/v2-ndjson vs dev | tasks passed per repeat | 3–3 vs 3–3 over 5 repeats | no verdict: ranges overlap |

## Runs

| Task | Ref | Mode | Repeat | Outcome | Reason | Bash | Read | Input | Cache writes | Cache reads | Output | Recorded |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | dev | with-skill | 1 | passed |  | 4 | 0 | 14 | 9199 | 57801 | 1501 | no |
| 4 | dev | with-skill | 1 | passed |  | 3 | 0 | 12 | 7504 | 42539 | 689 | – |
| 7 | dev | with-skill | 1 | passed |  | 3 | 0 | 12 | 8360 | 42972 | 750 | – |
| 1 | variant/v2-pretty | with-skill | 1 | passed |  | 2 | 0 | 10 | 9098 | 34120 | 630 | no |
| 4 | variant/v2-pretty | with-skill | 1 | passed |  | 3 | 0 | 12 | 7443 | 42510 | 519 | – |
| 7 | variant/v2-pretty | with-skill | 1 | passed |  | 6 | 0 | 18 | 9008 | 78253 | 1624 | – |
| 1 | variant/v2-ndjson | with-skill | 1 | passed |  | 5 | 0 | 16 | 10907 | 71689 | 1439 | yes |
| 4 | variant/v2-ndjson | with-skill | 1 | passed |  | 3 | 0 | 12 | 7313 | 42440 | 497 | – |
| 7 | variant/v2-ndjson | with-skill | 1 | passed |  | 5 | 0 | 16 | 7839 | 63374 | 1183 | – |
| 1 | dev | with-skill | 2 | passed |  | 6 | 0 | 18 | 10391 | 86077 | 1470 | yes |
| 4 | dev | with-skill | 2 | passed |  | 3 | 0 | 12 | 7308 | 42362 | 528 | – |
| 7 | dev | with-skill | 2 | passed |  | 6 | 0 | 18 | 8951 | 78379 | 1382 | – |
| 1 | variant/v2-pretty | with-skill | 2 | passed |  | 4 | 0 | 14 | 9148 | 58270 | 974 | yes |
| 4 | variant/v2-pretty | with-skill | 2 | passed |  | 3 | 0 | 12 | 7447 | 42510 | 499 | – |
| 7 | variant/v2-pretty | with-skill | 2 | passed |  | 5 | 0 | 16 | 9508 | 68410 | 1265 | – |
| 1 | variant/v2-ndjson | with-skill | 2 | passed |  | 4 | 0 | 14 | 9118 | 57876 | 1345 | yes |
| 4 | variant/v2-ndjson | with-skill | 2 | passed |  | 3 | 0 | 12 | 7327 | 42488 | 489 | – |
| 7 | variant/v2-ndjson | with-skill | 2 | passed |  | 7 | 0 | 20 | 9238 | 91087 | 1688 | – |
| 1 | dev | with-skill | 3 | passed |  | 3 | 0 | 12 | 8098 | 44116 | 857 | no |
| 4 | dev | with-skill | 3 | passed |  | 3 | 0 | 12 | 7327 | 42343 | 558 | – |
| 7 | dev | with-skill | 3 | passed |  | 5 | 0 | 16 | 8793 | 65912 | 1243 | – |
| 1 | variant/v2-pretty | with-skill | 3 | passed |  | 4 | 0 | 14 | 10156 | 60540 | 1617 | yes |
| 4 | variant/v2-pretty | with-skill | 3 | passed |  | 3 | 0 | 12 | 7685 | 42713 | 755 | – |
| 7 | variant/v2-pretty | with-skill | 3 | passed |  | 7 | 0 | 20 | 9456 | 91245 | 1872 | – |
| 1 | variant/v2-ndjson | with-skill | 3 | passed |  | 5 | 0 | 16 | 10890 | 71692 | 1311 | yes |
| 4 | variant/v2-ndjson | with-skill | 3 | passed |  | 3 | 0 | 12 | 7334 | 42458 | 534 | – |
| 7 | variant/v2-ndjson | with-skill | 3 | passed |  | 6 | 0 | 18 | 8284 | 75014 | 1569 | – |
| 1 | dev | with-skill | 4 | passed |  | 4 | 0 | 14 | 10288 | 59452 | 1410 | no |
| 4 | dev | with-skill | 4 | passed |  | 3 | 0 | 12 | 7465 | 42505 | 734 | – |
| 7 | dev | with-skill | 4 | passed |  | 7 | 0 | 20 | 9086 | 90205 | 1714 | – |
| 1 | variant/v2-pretty | with-skill | 4 | passed |  | 7 | 0 | 20 | 10243 | 98128 | 1886 | yes |
| 4 | variant/v2-pretty | with-skill | 4 | passed |  | 3 | 0 | 12 | 7311 | 42510 | 500 | – |
| 7 | variant/v2-pretty | with-skill | 4 | passed |  | 9 | 0 | 24 | 11138 | 120832 | 2370 | – |
| 1 | variant/v2-ndjson | with-skill | 4 | passed |  | 3 | 0 | 12 | 8810 | 45426 | 1086 | no |
| 4 | variant/v2-ndjson | with-skill | 4 | passed |  | 3 | 0 | 12 | 7235 | 42395 | 401 | – |
| 7 | variant/v2-ndjson | with-skill | 4 | passed |  | 8 | 0 | 22 | 9622 | 101686 | 2115 | – |
| 1 | dev | with-skill | 5 | passed |  | 3 | 0 | 12 | 8725 | 45206 | 1050 | no |
| 4 | dev | with-skill | 5 | passed |  | 3 | 0 | 12 | 7293 | 42362 | 479 | – |
| 7 | dev | with-skill | 5 | passed |  | 7 | 0 | 20 | 9083 | 90770 | 1546 | – |
| 1 | variant/v2-pretty | with-skill | 5 | passed |  | 6 | 0 | 18 | 10470 | 87471 | 1790 | no |
| 4 | variant/v2-pretty | with-skill | 5 | passed |  | 3 | 0 | 12 | 7447 | 42510 | 520 | – |
| 7 | variant/v2-pretty | with-skill | 5 | passed |  | 5 | 0 | 16 | 8908 | 66649 | 1529 | – |
| 1 | variant/v2-ndjson | with-skill | 5 | passed |  | 5 | 0 | 16 | 11348 | 72452 | 1684 | no |
| 4 | variant/v2-ndjson | with-skill | 5 | passed |  | 3 | 0 | 12 | 7356 | 42507 | 539 | – |
| 7 | variant/v2-ndjson | with-skill | 5 | passed |  | 9 | 0 | 24 | 9976 | 118228 | 1926 | – |
