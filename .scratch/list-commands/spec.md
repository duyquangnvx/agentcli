# List Commands

## Why

The yardstick's checklist says list commands are bounded by default and support `--limit`; today the bound is left to each author, and `ctx.truncated` lets any command point `next` anywhere. See [ADR 0007](../../docs/adr/0007-list-commands.md), which moves to `accepted` when ticket 02 lands. Item 2 of [the architecture spec](../completion/architecture.md).

## Decisions

### Declaring

- `list: { limit: 50 }` on `defineCommand` makes a **List Command**. Only a `read` command may declare it, and its `output` must be a `z.array(...)`; both are type errors, and `createCli` reports them too for an untyped definition.
- The framework adds two input fields, ordinary from there on (flags, help, `--schema`, `--input`, the Command Line round-trip):
  - `limit`: integer ≥ 1, default the declared value, no upper bound. Described as the maximum number of items to return.
  - `cursor`: optional string. Described as where to continue, taken from a previous call's `next.cursor`.
- The command's own `input` may not declare `limit` or `cursor`; `createCli` reports it. How `defineCommand` keeps the author's shape apart from the added fields is the implementer's call.
- `run` receives `limit` and `cursor` in its input, typed.

### Returning

- `run` returns the items when nothing remains, or `ctx.page(items, nextCursor)` when more do. `ctx.page` exists only on a List Command's context.
- More items than `limit` fails as `OUTPUT_INVALID`, like any other output that breaks its contract.
- `next` is `{ cursor, command }`; `command` is the same call with `--cursor` set, rendered by the Command Line module. JSON mode prints it as `{"next":{"cursor":…,"command":…}}`, last on stderr; TTY prints `more: <command>`. `RunResult.next` has the same shape.
- The cursor is opaque: the author encodes an offset, an API's page token, or its next URL. An invalid cursor is the author's usage error.

### Removed

- `ctx.truncated`, the `Truncated` class and `ReadContext`'s reason to exist. `next.input` goes.

### Example

`example/commands/list.ts` becomes a List Command: it returns an array of todos, its cursor encodes the offset, `offset` and `total` go.

## Out of scope

- An upper bound on `--limit`.
- A typed cursor or framework-checked cursor format.
- `docs/how-to/add-a-list-command.md`: item 5.
