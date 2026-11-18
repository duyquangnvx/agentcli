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
  env: storeEnv,
  examples: [
    { input: {} },
    { description: "Everything tagged work, including done", input: { all: true, tag: "work" } },
  ],
  run: async ({ all, tag }, ctx) =>
    (await load(ctx.env)).filter((t) => (all || !t.done) && (!tag || t.tags.includes(tag))),
  render: (todos) =>
    todos.map((t) => `${t.done ? "[x]" : "[ ]"} #${t.id} ${t.title} (${t.priority})`).join("\n") ||
    "No todos.",
});
