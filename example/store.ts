import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { CliError, ExitCode } from "../src/index.ts";

export const storeEnv = z.object({
  TODO_FILE: z.string().default(".todos.json").describe("Path to the JSON store"),
});
type Env = z.output<typeof storeEnv>;

export const Todo = z.object({
  id: z.number().int(),
  title: z.string(),
  priority: z.enum(["low", "medium", "high"]),
  tags: z.array(z.string()),
  done: z.boolean(),
});
export type Todo = z.infer<typeof Todo>;

const file = (env: Env) => env.TODO_FILE;

export async function load(env: Env): Promise<Todo[]> {
  try {
    return z.array(Todo).parse(JSON.parse(await readFile(file(env), "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw new Error(`Failed to load todos from ${file(env)}`, {
      cause: error,
    });
  }
}

export const findErrors = {
  NOT_FOUND: { exit: "notFound", description: "No todo has that id." },
} as const;

export async function findTodo(env: Env, id: number): Promise<Todo> {
  const todo = (await load(env)).find((t) => t.id === id);
  if (!todo) {
    throw new CliError("NOT_FOUND", `No todo with id ${id}.`, {
      hint: "Run `todo list --all` to see valid ids.",
      exitCode: ExitCode.notFound,
    });
  }
  return todo;
}

export const save = (env: Env, todos: readonly Todo[]): Promise<void> =>
  writeFile(file(env), JSON.stringify(todos, null, 2));
