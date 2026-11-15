import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { CliError, ExitCode } from "../src/index.js";

export const Todo = z.object({
  id: z.number().int(),
  title: z.string(),
  priority: z.enum(["low", "medium", "high"]),
  tags: z.array(z.string()),
  done: z.boolean(),
});
export type Todo = z.infer<typeof Todo>;

const file = (env: Record<string, string | undefined>) =>
  env.TODO_FILE ?? ".todos.json";

export async function load(
  env: Record<string, string | undefined>,
): Promise<Todo[]> {
  try {
    return z.array(Todo).parse(JSON.parse(await readFile(file(env), "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return [];
    throw new Error(`Failed to load todos from ${file(env)}`, {
      cause: error,
    });
  }
}

export async function findTodo(
  env: Record<string, string | undefined>,
  id: number,
): Promise<Todo> {
  const todo = (await load(env)).find((t) => t.id === id);
  if (!todo) {
    throw new CliError("NOT_FOUND", `No todo with id ${id}.`, {
      hint: "Run `todo list --all` to see valid ids.",
      exitCode: ExitCode.notFound,
    });
  }
  return todo;
}

export const save = (env: Record<string, string | undefined>, todos: Todo[]) =>
  writeFile(file(env), JSON.stringify(todos, null, 2));
