import { z } from "zod";
import { CliError, defineCommand } from "../../src/index.js";
import { load, save } from "../store.js";

export const remove = defineCommand({
  description: "Permanently delete a todo.",
  input: z.object({ id: z.number().int().describe("Todo id, from `todo list`") }),
  output: z.object({ removed: z.number().int() }),
  positionals: ["id"],
  destructive: true,
  examples: [{ input: { id: 3 } }],
  async run({ id }, ctx) {
    const todos = await load(ctx.env);
    if (!todos.some((t) => t.id === id)) {
      throw new CliError("NOT_FOUND", `No todo with id ${id}.`, { hint: "Run `todo list --all` to see valid ids." });
    }
    await save(ctx.env, todos.filter((t) => t.id !== id));
    return { removed: id };
  },
});
