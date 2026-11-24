import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

import { findErrors, findTodo, load, save, storeEnv, Todo } from "../store.ts";

export const remove = defineCommand({
  description: "Remove a todo by its id.",
  input: z.object({
    id: z.number().int().describe("Todo id, from `todo list`"),
  }),
  output: Todo,
  positionals: ["id"],
  env: storeEnv,
  errors: findErrors,
  effect: "destructive",
  target: "id",
  examples: [{ input: { id: 3 } }],
  plan: async ({ id }, ctx) => ({ remove: await findTodo(ctx.env, id) }),
  async apply({ remove }, ctx) {
    await save(
      ctx.env,
      (await load(ctx.env)).filter((t) => t.id !== remove.id),
    );
    return remove;
  },
  render: (t) => `Removed #${t.id}: ${t.title}`,
});
