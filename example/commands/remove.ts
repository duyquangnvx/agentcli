import { z } from "zod";
import { defineCommand } from "../../src/index.ts";
import { findErrors, findTodo, load, save, storeEnv } from "../store.ts";

export const remove = defineCommand({
  description: "Permanently delete a todo.",
  input: z.object({
    id: z.number().int().describe("Todo id, from `todo list`"),
  }),
  output: z.object({ removed: z.number().int() }),
  positionals: ["id"],
  effect: "destructive",
  env: storeEnv,
  errors: findErrors,
  examples: [{ input: { id: 3 } }],
  plan: async ({ id }, ctx) => ({ remove: await findTodo(ctx.env, id) }),
  async apply({ remove }, ctx) {
    await save(
      ctx.env,
      (await load(ctx.env)).filter((t) => t.id !== remove.id),
    );
    return { removed: remove.id };
  },
});
