import { z } from "zod";
import { CliError, defineCommand, ExitCode } from "../../src/index.js";
import { load, save, Todo } from "../store.js";

export const done = defineCommand({
  description: "Mark a todo as completed.",
  input: z.object({ id: z.number().int().describe("Todo id, from `todo list`") }),
  output: Todo,
  positionals: ["id"],
  effect: "write",
  examples: [{ input: { id: 3 } }],
  async plan({ id }, ctx) {
    const todo = (await load(ctx.env)).find((t) => t.id === id);
    if (!todo) {
      throw new CliError("NOT_FOUND", `No todo with id ${id}.`, {
        hint: "Run `todo list --all` to see valid ids.",
        exitCode: ExitCode.notFound,
      });
    }
    return { update: { ...todo, done: true } };
  },
  async apply({ update }, ctx) {
    await save(ctx.env, (await load(ctx.env)).map((t) => (t.id === update.id ? update : t)));
    return update;
  },
});
