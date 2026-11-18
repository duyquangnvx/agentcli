import { readFile } from "node:fs/promises";
import { CliError } from "@duyquangnvx/agentcli";
import { z } from "zod";

const DEFAULT_FILE = ".todos.json";

// Read from the process until the kernel declares env per command.
const todoFile = (): string => process.env.TODO_FILE || DEFAULT_FILE;

export const Todo = z.object({
  id: z.number().int(),
  title: z.string(),
  priority: z.enum(["low", "medium", "high"]),
  tags: z.array(z.string()),
  done: z.boolean(),
});
export type Todo = z.infer<typeof Todo>;

export async function load(): Promise<Todo[]> {
  const file = todoFile();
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

export async function findTodo(id: number): Promise<Todo> {
  const todo = (await load()).find((t) => t.id === id);
  if (!todo) {
    throw new CliError("NOT_FOUND", `No todo with id ${id}.`, {
      hint: "Run `todo list --all` to see valid ids.",
    });
  }
  return todo;
}
