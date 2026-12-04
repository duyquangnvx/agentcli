---
status: accepted
---

# `--limit` is the total under `--export`

Amends [ADR 0007](0007-list-commands.md). `--export` on a List Command runs it through all of its pages into one JSONL Output File (ADR 0050), as the framework drives a job (ADR 0012). Under `--export`, `--limit` is the total number of items to write, 10000 by default, and each page is the size the command declares as `list.limit`, which the caller cannot change. So `--limit` means "at most N items" in both modes, and `--max`, `--count` and `-n`, which an unknown-flag hint already sends to `--limit`, still lead to the right flag. `--per-page` and `--page-size`, which the same hint sends to `--limit` without `--export`, are refused under it as a usage error whose hint says `--limit` is the total, since there they would mean the opposite. The refusal reads the typed flags only: with `--export` given inside `--input`, `--per-page` gets the plain hint toward `--limit`, still a usage error, a known gap accepted as rare.

JSON Schema holds one `default`, so `--limit`'s stays `list.limit`, the page size of a call without `--export`; its description in help and `--schema` says that under `--export` it is the total, 10000 by default. A caller reading only `default` sees the smaller number, which bounds an export it did not size; the cost is a `next` to continue, not an unbounded file.

Reaching the total with items left is a success with `next`, the same export from the cursor where it stopped, into a new file: the total is a chosen bound, not a failure. A page that fails ends the call with that page's error and Exit Class, its `details` naming how far the export got and its `hint` the call that resumes from the cursor. A resumed export never appends, since appending would need a flag naming the old file and a rule for one changed between calls, while JSONL files join with `cat`.

A page that returns the cursor it was called with would make the export loop, so it stops as `OUTPUT_INVALID` with no resume line. Only that case is caught: a cycle through several cursors, such as A, B, A, is not; with items it ends at the total, and with empty pages it runs until the call is cancelled. Empty pages with a new cursor are legitimate and keep going.

## Considered Options

- `--limit` stays the page size, with `--max-items` for the total: rejected, two flags for "how many", and `--max`, which the unknown-flag hint sends to `--limit`, would then set the page size of an export.
- `--per-page` as a real flag for the page size under `--export`: rejected, a page is one `run` and one API request, which the command's author sizes for the API; the caller gains nothing by tuning it.
- No total by default: rejected, an agent that types `--export` on a large list would fill the disk and its wait before it sees a result.
