import { z } from "zod";
import { defineCommand, UsageError } from "../../src/index.ts";
import { load, storeEnv, Todo } from "../store.ts";

const offsetOf = (cursor: string | undefined): number => {
  if (cursor === undefined) return 0;
  const offset = Number(cursor);
  if (Number.isInteger(offset) && offset >= 0) return offset;
  throw new UsageError("INVALID_CURSOR", `"${cursor}" is not a cursor this command returned.`, {
    hint: "Pass the next.cursor of a previous `todo list`, or drop --cursor to start over.",
  });
};

export const list = defineCommand({
  description: "List todos, open ones only unless --all is set.",
  input: z.object({
    all: z.boolean().default(false).describe("Include completed todos"),
    tag: z.string().optional().describe("Only todos carrying this tag"),
  }),
  output: z.array(Todo),
  list: { limit: 50 },
  errors: {
    INVALID_CURSOR: { exit: "usage", description: "--cursor is not one this command returned." },
  },
  env: storeEnv,
  examples: [
    { input: {} },
    {
      description: "Everything tagged work, including done",
      input: { all: true, tag: "work" },
    },
  ],
  async run({ all, tag, limit, cursor }, ctx) {
    const offset = offsetOf(cursor);
    const matching = (await load(ctx.env)).filter(
      (t) => (all || !t.done) && (!tag || t.tags.includes(tag)),
    );
    const items = matching.slice(offset, offset + limit);
    const end = offset + limit;
    return end < matching.length ? ctx.page(items, String(end)) : items;
  },
  render: (todos) =>
    todos.map((t) => `${t.done ? "[x]" : "[ ]"} #${t.id} ${t.title} (${t.priority})`).join("\n") ||
    "No todos.",
});
