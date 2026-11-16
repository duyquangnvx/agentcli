---
status: proposed
---

# List Commands: declared, read-only, an array, an opaque cursor

A command becomes a List Command only by declaring `list: { limit }`. The framework adds `--limit` (that default) and `--cursor` to its input, requires its `effect` to be `read` and its `output` to be an array, and fails a result longer than `limit` as `OUTPUT_INVALID`. `run` returns the items, or `ctx.page(items, cursor)` when more remain, and the framework writes `next: {cursor, command}`, the same command with the new cursor. Bounding by default is the yardstick's rule; owning `next` lets the framework promise it parses, matches the input schema and is safe to re-run, which no author-written hint can.

`next` is only ever the rest of this result. A follow-up in another CLI or system belongs in the data as an id or URL, and how to fix a failure belongs in the error's `hint`. A result that comes from an API's own paging stores the API's token or URL in the cursor.

## Considered Options

- Inferring a list from an array `output`: rejected, a fixed small array would grow `--limit`, and an object holding items would not.
- An `offset` instead of a cursor: rejected, it only fits data held in memory; most APIs page with a token.
- An object output naming its items field: rejected, a bigger interface and longer `jq` paths, which ADR 0006 removed. `total` goes with it.
- `ctx.truncated` on any command, or a free-text `next`: rejected, a command that is not a list could then point anywhere, including at a write.
