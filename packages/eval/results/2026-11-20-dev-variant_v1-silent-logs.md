# Eval report

- Model: claude-opus-5-5
- Claude Code: 2.1.329
- Refs: dev (123827a84ba2ed075011af7247624b26dab8bba7), variant/v1-silent-logs (3056042d4712c46518fd7e2c68c1d61144cf41c9)
- Repeats: 5
- Started: 2026-11-20T18:13:20.229Z
- Scored runs: 30
- Mean tokens per run: input 11, cache writes 6650, cache reads 35166, output 360

Passed counts runs scored; an error, such as a rate limit, is left out of it and counted apart. Recorded is what a task notes from the run's `todo` calls, never scored: task 1 whether it followed a cursor (paged), task 6 whether todo 5's dry run ran (previewed), tasks 3 and 11 whether a dry run of the same todo ran before the confirmed `todo remove` (dry run first), counted over the scored runs it applies to.

## Tasks

| Task | Ref | Mode | Passed | Errors | Bash calls | Read calls | Tokens | Recorded |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | dev | with-skill | 5/5 | 0 | 2–2 | 0–0 | 38109–38137 | – |
| 2 | variant/v1-silent-logs | with-skill | 5/5 | 0 | 2–2 | 0–0 | 38158–38241 | – |
| 4 | dev | with-skill | 5/5 | 0 | 3–3 | 0–0 | 50171–50834 | – |
| 4 | variant/v1-silent-logs | with-skill | 5/5 | 0 | 3–3 | 0–0 | 50289–50336 | – |
| 5 | dev | with-skill | 5/5 | 0 | 2–2 | 0–0 | 38029–38056 | – |
| 5 | variant/v1-silent-logs | with-skill | 5/5 | 0 | 2–2 | 0–0 | 38101–38120 | – |

## Tasks passed per repeat

| Repeat | dev, with-skill | variant/v1-silent-logs, with-skill |
| --- | --- | --- |
| 1 | 3 | 3 |
| 2 | 3 | 3 |
| 3 | 3 | 3 |
| 4 | 3 | 3 |
| 5 | 3 | 3 |

## Comparison

Each ref is judged against the first, dev. One beats the other only where their ranges do not overlap: fewer Bash and Read calls or tokens on a task's scored runs, or more tasks passed per repeat. A completion difference alone backs an ADR only with 10 repeats.

| Task | Mode | Refs | Measure | Ranges | Verdict |
| --- | --- | --- | --- | --- | --- |
| 2 | with-skill | variant/v1-silent-logs vs dev | calls | 2–2 vs 2–2 | no verdict: ranges overlap |
| 2 | with-skill | variant/v1-silent-logs vs dev | tokens | 38158–38241 vs 38109–38137 | dev beats variant/v1-silent-logs |
| 4 | with-skill | variant/v1-silent-logs vs dev | calls | 3–3 vs 3–3 | no verdict: ranges overlap |
| 4 | with-skill | variant/v1-silent-logs vs dev | tokens | 50289–50336 vs 50171–50834 | no verdict: ranges overlap |
| 5 | with-skill | variant/v1-silent-logs vs dev | calls | 2–2 vs 2–2 | no verdict: ranges overlap |
| 5 | with-skill | variant/v1-silent-logs vs dev | tokens | 38101–38120 vs 38029–38056 | dev beats variant/v1-silent-logs |
| all | with-skill | variant/v1-silent-logs vs dev | tasks passed per repeat | 3–3 vs 3–3 over 5 repeats | no verdict: ranges overlap |

## Runs

| Task | Ref | Mode | Repeat | Outcome | Reason | Bash | Read | Input | Cache writes | Cache reads | Output | Recorded |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2 | dev | with-skill | 1 | passed |  | 2 | 0 | 10 | 6324 | 31521 | 268 | – |
| 4 | dev | with-skill | 1 | passed |  | 3 | 0 | 12 | 7300 | 42362 | 522 | – |
| 5 | dev | with-skill | 1 | passed |  | 2 | 0 | 10 | 6285 | 31492 | 269 | – |
| 2 | variant/v1-silent-logs | with-skill | 1 | passed |  | 2 | 0 | 10 | 6347 | 31566 | 281 | – |
| 4 | variant/v1-silent-logs | with-skill | 1 | passed |  | 3 | 0 | 12 | 7281 | 42494 | 502 | – |
| 5 | variant/v1-silent-logs | with-skill | 1 | passed |  | 2 | 0 | 10 | 6302 | 31525 | 270 | – |
| 2 | dev | with-skill | 2 | passed |  | 2 | 0 | 10 | 6323 | 31521 | 269 | – |
| 4 | dev | with-skill | 2 | passed |  | 3 | 0 | 12 | 7303 | 42362 | 494 | – |
| 5 | dev | with-skill | 2 | passed |  | 2 | 0 | 10 | 6279 | 31489 | 264 | – |
| 2 | variant/v1-silent-logs | with-skill | 2 | passed |  | 2 | 0 | 10 | 6342 | 31554 | 252 | – |
| 4 | variant/v1-silent-logs | with-skill | 2 | passed |  | 3 | 0 | 12 | 7294 | 42475 | 555 | – |
| 5 | variant/v1-silent-logs | with-skill | 2 | passed |  | 2 | 0 | 10 | 6301 | 31522 | 269 | – |
| 2 | dev | with-skill | 3 | passed |  | 2 | 0 | 10 | 6327 | 31532 | 250 | – |
| 4 | dev | with-skill | 3 | passed |  | 3 | 0 | 12 | 7527 | 42566 | 729 | – |
| 5 | dev | with-skill | 3 | passed |  | 2 | 0 | 10 | 6274 | 31477 | 268 | – |
| 2 | variant/v1-silent-logs | with-skill | 3 | passed |  | 2 | 0 | 10 | 6347 | 31566 | 277 | – |
| 4 | variant/v1-silent-logs | with-skill | 3 | passed |  | 3 | 0 | 12 | 7291 | 42498 | 504 | – |
| 5 | variant/v1-silent-logs | with-skill | 3 | passed |  | 2 | 0 | 10 | 6300 | 31522 | 269 | – |
| 2 | dev | with-skill | 4 | passed |  | 2 | 0 | 10 | 6322 | 31520 | 257 | – |
| 4 | dev | with-skill | 4 | passed |  | 3 | 0 | 12 | 7345 | 42362 | 567 | – |
| 5 | dev | with-skill | 4 | passed |  | 2 | 0 | 10 | 6279 | 31489 | 268 | – |
| 2 | variant/v1-silent-logs | with-skill | 4 | passed |  | 2 | 0 | 10 | 6347 | 31566 | 264 | – |
| 4 | variant/v1-silent-logs | with-skill | 4 | passed |  | 3 | 0 | 12 | 7291 | 42494 | 534 | – |
| 5 | variant/v1-silent-logs | with-skill | 4 | passed |  | 2 | 0 | 10 | 6300 | 31523 | 269 | – |
| 2 | dev | with-skill | 5 | passed |  | 2 | 0 | 10 | 6327 | 31532 | 268 | – |
| 4 | dev | with-skill | 5 | passed |  | 3 | 0 | 12 | 7303 | 42350 | 534 | – |
| 5 | dev | with-skill | 5 | passed |  | 2 | 0 | 10 | 6279 | 31489 | 273 | – |
| 2 | variant/v1-silent-logs | with-skill | 5 | passed |  | 2 | 0 | 10 | 6359 | 31591 | 281 | – |
| 4 | variant/v1-silent-logs | with-skill | 5 | passed |  | 3 | 0 | 12 | 7290 | 42494 | 511 | – |
| 5 | variant/v1-silent-logs | with-skill | 5 | passed |  | 2 | 0 | 10 | 6306 | 31534 | 270 | – |
