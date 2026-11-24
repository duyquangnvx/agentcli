import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

import { load, save, storeEnv, Todo } from "../store.ts";

export const add = defineCommand({
  description: "Create a todo and return it with its new id.",
  input: z.object({
    title: z.string().min(1).describe("What needs doing"),
    priority: Todo.shape.priority.default("medium").describe("Urgency"),
    tags: z.array(z.string()).default([]).describe("Labels; repeat the flag for several"),
  }),
  output: Todo,
  positionals: ["title"],
  env: storeEnv,
  effect: "write",
  examples: [
    { input: { title: "Buy milk" } },
    {
      description: "High priority with two tags",
      input: { title: "File taxes", priority: "high", tags: ["money", "q4"] },
    },
  ],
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
    ctx.log(`Saved todo ${create.id} to the store.`);
    return create;
  },
  render: (todo) => `Added #${todo.id}: ${todo.title}`,
});
