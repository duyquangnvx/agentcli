import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

import { load, storeEnv, Todo } from "../store.ts";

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
    { description: "Everything tagged work, including done", input: { all: true, tag: "work" } },
  ],
  async run({ all, tag, limit, cursor }, ctx) {
    if (cursor !== undefined && !/^\d+$/.test(cursor)) {
      throw ctx.fail("INVALID_CURSOR", `"${cursor}" is not a cursor this command returned.`, {
        hint: "Pass the next.cursor of a previous `todo list`, or drop --cursor to start over.",
      });
    }
    const matching = (await load(ctx.env)).filter(
      (t) => (all || !t.done) && (!tag || t.tags.includes(tag)),
    );
    const offset = Number(cursor ?? 0);
    const end = offset + limit;
    const items = matching.slice(offset, end);
    return end < matching.length ? ctx.page(items, String(end)) : items;
  },
  render: (todos) =>
    todos.map((t) => `${t.done ? "[x]" : "[ ]"} #${t.id} ${t.title} (${t.priority})`).join("\n") ||
    "No todos.",
});
