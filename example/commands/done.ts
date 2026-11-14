import { z } from "zod";
import { CliError, defineCommand } from "../../src/index.js";
import { load, save, Todo } from "../store.js";

export const done = defineCommand({
  description: "Mark a todo as completed.",
  input: z.object({ id: z.number().int().describe("Todo id, from `todo list`") }),
  output: Todo,
  positionals: ["id"],
  examples: [{ input: { id: 3 } }],
  async run({ id }, ctx) {
    const todos = await load(ctx.env);
    const todo = todos.find((t) => t.id === id);
    if (!todo) {
      throw new CliError("NOT_FOUND", `No todo with id ${id}.`, { hint: "Run `todo list --all` to see valid ids." });
    }
    todo.done = true;
    await save(ctx.env, todos);
    return todo;
  },
});
