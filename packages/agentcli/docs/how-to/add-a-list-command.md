# Add a List Command

A List Command returns a bounded page of items, and a Cursor to fetch the rest. Declare `list: { limit }` on a `read` command whose `output` is a `z.array(...)`; everything else about the command is as in [Add a command](add-a-command.md). What a caller sees, `next` on the last line of stderr, is in the [README](../../README.md#what-the-calling-agent-gets).

## A list over data in memory

```ts
import { CliError, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const Bookmark = z.object({ url: z.string(), title: z.string(), tag: z.string() });
type Bookmark = z.infer<typeof Bookmark>;

const saved: Bookmark[] = [
  { url: "https://example.com", title: "Example Domain", tag: "docs" },
  { url: "https://nodejs.org", title: "Node.js", tag: "docs" },
  { url: "https://zod.dev", title: "Zod", tag: "libs" },
];

const offsetOf = (cursor: string | undefined): number => {
  if (cursor === undefined) return 0;
  const offset = Number(cursor);
  if (Number.isInteger(offset) && offset >= 0) return offset;
  throw new CliError("INVALID_CURSOR", `"${cursor}" is not a cursor this command returned.`, {
    hint: "Pass the next.cursor of a previous `bookmarks list`, or drop --cursor to start over.",
  });
};

export const list = defineCommand({
  description: "List saved bookmarks, optionally only those with one tag.",
  input: z.object({
    tag: z.string().optional().describe("Only bookmarks carrying this tag"),
  }),
  output: z.array(Bookmark),
  list: { limit: 50 },
  errors: {
    INVALID_CURSOR: { exit: "usage", description: "--cursor is not one this command returned." },
  },
  examples: [{ input: {} }, { description: "Only docs", input: { tag: "docs" } }],
  run({ tag, limit, cursor }, ctx) {
    const offset = offsetOf(cursor);
    const matching = saved.filter((b) => !tag || b.tag === tag);
    const end = offset + limit;
    const items = matching.slice(offset, end);
    return end < matching.length ? ctx.page(items, String(end)) : items;
  },
});
```

- **`list: { limit }`** adds two fields to the input: `limit`, an integer of at least 1 that defaults to the declared one, and `cursor`, an optional string. `run` receives both, an example may set them, and `--help` and `--schema` show them. Do not declare either in `input`; `createCli` rejects that. A caller may pass any `--limit` of at least 1, so cap it yourself if a larger page would be too costly.
- **The cursor** is an opaque string only this command reads. Encode whatever `run` needs to continue, here the offset of the next item. A list backed by an API stores the API's own page token or URL in it instead; see [ADR 0007](https://github.com/duyquangnvx/agentcli/blob/main/docs/adr/0007-list-commands.md).
- **`ctx.page(items, cursor)`** is what `run` returns when more items remain; return the plain array on the last page. `ctx.page` exists only on a List Command. The framework then writes `next`: the same call as the caller typed it, `--limit`, `--fields` and an explicit `--json` included, with `--cursor` set, and the cursor, so `bookmarks list --tag docs --limit 1` ends stderr with `{"next":{"command":"bookmarks list --tag docs --limit 1 --cursor 1","cursor":"1"}}`. A cursor that is not a non-empty string, or that holds a NUL character, fails the call as `OUTPUT_INVALID`, since its `next` would repeat the page or not reach the command. `next` leaves out values the caller did not pass, so the next call applies the defaults again: anything a later page must see unchanged, such as a snapshot time or a sort key, belongs in the cursor.
- **More items than `limit`** fail the call as `OUTPUT_INVALID`, a bug in the command, so slice before returning.
- **A cursor `run` cannot read** is the caller's mistake: throw `CliError` with a code declared in `errors` as `usage`, here `INVALID_CURSOR`, and a `hint` that says how to get a valid one. It exits with code 2, like any usage error.

## What the framework rejects

`createCli` reports a List Command whose `effect` is not `read`, whose `output` is not a `z.array(...)`, or whose `limit` is not an integer of at least 1. The first two are also type errors in `defineCommand`. A follow-up that is not the rest of this list, such as a command in another CLI or how to fix a failure, does not go in `next`: put an id or URL in the data, or a `hint` on the error.
