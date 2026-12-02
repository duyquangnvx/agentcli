import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test } from "vitest";

import { tempDir } from "../../../scripts/temp-dir.ts";

const todo = fileURLToPath(new URL("../src/todo.ts", import.meta.url));
const MORE_THAN_THE_DEFAULT_LIMIT = 60;
const HEAD_BYTES = 200;

test("todo list 2>&1 | head -c 200 keeps the next line", async () => {
  const file = join(await tempDir("todo-"), "todos.json");
  const todos = Array.from({ length: MORE_THAN_THE_DEFAULT_LIMIT }, (_, i) => ({
    id: i + 1,
    title: `Todo ${i + 1}`,
    priority: "medium",
    tags: [],
    done: false,
  }));
  await writeFile(file, JSON.stringify(todos));
  const { stdout } = await promisify(execFile)(
    "sh",
    [
      "-c",
      `"$0" --conditions=source "$1" list 2>&1 | head -c ${HEAD_BYTES}`,
      process.execPath,
      todo,
    ],
    { env: { PATH: process.env.PATH ?? "", TODO_FILE: file } },
  );
  expect(stdout.split("\n")[0]).toBe('{"next":{"command":"todo list --cursor 50","cursor":"50"}}');
});
