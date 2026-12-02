import { readFile, writeFile } from "node:fs/promises";

import { CliError } from "@duyquangnvx/agentcli";
import { z } from "zod";

export const storeEnv = z.object({
  TODO_FILE: z.string().default(".todos.json").describe("Path to the JSON store"),
});
type StoreEnv = z.output<typeof storeEnv>;

export const Todo = z.object({
  id: z.number().int(),
  title: z.string(),
  priority: z.enum(["low", "medium", "high"]),
  tags: z.array(z.string()),
  done: z.boolean(),
});
export type Todo = z.infer<typeof Todo>;

export async function load({ TODO_FILE: file }: StoreEnv): Promise<Todo[]> {
  try {
    return z.array(Todo).parse(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw new Error(`Failed to load todos from ${file}`, { cause: error });
  }
}

export const findErrors = {
  NOT_FOUND: { exit: "notFound", description: "No todo has that id." },
} as const;

export async function findTodo(env: StoreEnv, id: number): Promise<Todo> {
  const todo = (await load(env)).find((t) => t.id === id);
  if (!todo) {
    throw new CliError("NOT_FOUND", `No todo with id ${id}.`, {
      hint: "Run `todo list --all` to see valid ids.",
    });
  }
  return todo;
}

export const save = ({ TODO_FILE: file }: StoreEnv, todos: readonly Todo[]): Promise<void> =>
  writeFile(file, JSON.stringify(todos, null, 2));
