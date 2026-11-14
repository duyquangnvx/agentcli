import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";

export const Todo = z.object({
  id: z.number().int(),
  title: z.string(),
  priority: z.enum(["low", "medium", "high"]),
  tags: z.array(z.string()),
  done: z.boolean(),
});
export type Todo = z.infer<typeof Todo>;

const file = (env: Record<string, string | undefined>) => env.TODO_FILE ?? ".todos.json";

export async function load(env: Record<string, string | undefined>): Promise<Todo[]> {
  try {
    return z.array(Todo).parse(JSON.parse(await readFile(file(env), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export const save = (env: Record<string, string | undefined>, todos: Todo[]) =>
  writeFile(file(env), JSON.stringify(todos, null, 2));
