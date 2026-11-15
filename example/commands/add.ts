import { z } from "zod";
import { defineCommand } from "../../src/index.js";
import { load, save, Todo } from "../store.js";

export const add = defineCommand({
  description: "Create a todo and return it with its new id.",
  input: z.object({
    title: z.string().min(1).describe("What needs doing"),
    priority: z
      .enum(["low", "medium", "high"])
      .default("medium")
      .describe("Urgency"),
    tags: z
      .array(z.string())
      .default([])
      .describe("Labels; repeat the flag for several"),
  }),
  output: Todo,
  positionals: ["title"],
  examples: [
    { input: { title: "Buy milk" } },
    {
      description: "High priority with two tags",
      input: { title: "File taxes", priority: "high", tags: ["money", "q4"] },
    },
  ],
  effect: "write",
  async plan(input, ctx) {
    const todos = await load(ctx.env);
    const create: Todo = {
      id: Math.max(0, ...todos.map((t) => t.id)) + 1,
      ...input,
      done: false,
    };
    return { create };
  },
  async apply({ create }, ctx) {
    await save(ctx.env, [...(await load(ctx.env)), create]);
    return create;
  },
  render: (todo) => `Added #${todo.id}: ${todo.title}`,
});
