import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

import { findErrors, findTodo, storeEnv, Todo } from "../store.ts";

export const show = defineCommand({
  description: "Show one todo by its id.",
  input: z.object({
    id: z.number().int().describe("Todo id, from `todo list`"),
  }),
  output: Todo,
  env: storeEnv,
  positionals: ["id"],
  errors: findErrors,
  examples: [{ input: { id: 3 } }],
  run: ({ id }, ctx) => findTodo(ctx.env, id),
  render: (t) => `#${t.id} ${t.title} (${t.priority})${t.done ? " done" : ""}`,
});
