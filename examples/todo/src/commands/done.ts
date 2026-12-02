import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

import { findErrors, findTodo, load, save, storeEnv, Todo } from "../store.ts";

export const done = defineCommand({
  description: "Mark a todo as completed.",
  input: z.object({
    id: z.number().int().describe("Todo id, from `todo list`"),
  }),
  output: Todo,
  positionals: ["id"],
  env: storeEnv,
  errors: findErrors,
  effect: "write",
  examples: [{ input: { id: 3 } }],
  plan: async ({ id }, ctx) => ({ update: { ...(await findTodo(ctx.env, id)), done: true } }),
  async apply({ update }, ctx) {
    await save(
      ctx.env,
      (await load(ctx.env)).map((t) => (t.id === update.id ? update : t)),
    );
    ctx.log(`Marked todo ${update.id} done in the store.`);
    return update;
  },
  render: (t) => `Done #${t.id}: ${t.title}`,
});
