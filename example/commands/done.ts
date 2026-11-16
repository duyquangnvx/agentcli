import { z } from "zod";
import { defineCommand } from "../../src/index.ts";
import { findErrors, findTodo, load, save, storeEnv, Todo } from "../store.ts";

export const done = defineCommand({
  description: "Mark a todo as completed.",
  input: z.object({
    id: z.number().int().describe("Todo id, from `todo list`"),
  }),
  output: Todo,
  positionals: ["id"],
  effect: "write",
  env: storeEnv,
  errors: findErrors,
  examples: [{ input: { id: 3 } }],
  plan: async ({ id }, ctx) => ({
    update: { ...(await findTodo(ctx.env, id)), done: true },
  }),
  async apply({ update }, ctx) {
    await save(
      ctx.env,
      (await load(ctx.env)).map((t) => (t.id === update.id ? update : t)),
    );
    return update;
  },
});
