import { z } from "zod";
import { defineCommand } from "../../src/index.js";
import { load, storeEnv, Todo } from "../store.js";

export const list = defineCommand({
  description: "List todos, open ones only unless --all is set.",
  input: z.object({
    all: z.boolean().default(false).describe("Include completed todos"),
    tag: z.string().optional().describe("Only todos carrying this tag"),
    limit: z
      .number()
      .int()
      .positive()
      .default(50)
      .describe("Maximum number of todos to return"),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe("Number of matching todos to skip"),
  }),
  output: z.object({ todos: z.array(Todo), total: z.number().int() }),
  env: storeEnv,
  examples: [
    { input: {} },
    {
      description: "Everything tagged work, including done",
      input: { all: true, tag: "work" },
    },
  ],
  async run(input, ctx) {
    const { all, tag, limit, offset } = input;
    const matching = (await load(ctx.env)).filter(
      (t) => (all || !t.done) && (!tag || t.tags.includes(tag)),
    );
    const page = {
      todos: matching.slice(offset, offset + limit),
      total: matching.length,
    };
    if (offset + limit >= matching.length) return page;
    return ctx.truncated(page, { ...input, offset: offset + limit });
  },
  render: ({ todos }) =>
    todos
      .map(
        (t) => `${t.done ? "[x]" : "[ ]"} #${t.id} ${t.title} (${t.priority})`,
      )
      .join("\n") || "No todos.",
});
