import { z } from "zod";
import { CliError, defineCommand, ExitCode } from "../../src/index.js";
import { load, save } from "../store.js";

export const remove = defineCommand({
  description: "Permanently delete a todo.",
  input: z.object({ id: z.number().int().describe("Todo id, from `todo list`") }),
  output: z.object({ removed: z.number().int() }),
  positionals: ["id"],
  effect: "destructive",
  examples: [{ input: { id: 3 } }],
  async plan({ id }, ctx) {
    const todo = (await load(ctx.env)).find((t) => t.id === id);
    if (!todo) {
      throw new CliError("NOT_FOUND", `No todo with id ${id}.`, {
        hint: "Run `todo list --all` to see valid ids.",
        exitCode: ExitCode.notFound,
      });
    }
    return { remove: todo };
  },
  async apply({ remove }, ctx) {
    await save(ctx.env, (await load(ctx.env)).filter((t) => t.id !== remove.id));
    return { removed: remove.id };
  },
});
