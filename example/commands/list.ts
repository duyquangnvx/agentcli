import { z } from "zod";
import { defineCommand } from "../../src/index.js";
import { load, Todo } from "../store.js";

export const list = defineCommand({
  description: "List todos, open ones only unless --all is set.",
  input: z.object({
    all: z.boolean().default(false).describe("Include completed todos"),
    tag: z.string().optional().describe("Only todos carrying this tag"),
    limit: z.number().int().positive().default(50).describe("Maximum number of todos to return"),
  }),
  output: z.object({ todos: z.array(Todo), total: z.number().int() }),
  examples: [
    { input: {} },
    { description: "Everything tagged work, including done", input: { all: true, tag: "work" } },
  ],
  async run({ all, tag, limit }, ctx) {
    const matching = (await load(ctx.env)).filter((t) => (all || !t.done) && (!tag || t.tags.includes(tag)));
    return { todos: matching.slice(0, limit), total: matching.length };
  },
  render: ({ todos }) => todos.map((t) => `${t.done ? "[x]" : "[ ]"} #${t.id} ${t.title} (${t.priority})`).join("\n") || "No todos.",
});
