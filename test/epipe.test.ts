import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";
import { checkConformance } from "../src/testkit/index.ts";

const script = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const todo = script("../example/todo.ts");
const missing = script("./fixtures/missing.ts");

let scratch: string;
beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "epipe-"));
});
afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

/** Spawns `node file ...argv` with the parent's read end of `closed` shut before the child writes. */
function spawnClosed(
  file: string,
  argv: string[],
  closed: "stdout" | "stderr",
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...argv], {
      env: { PATH: process.env.PATH ?? "", TODO_FILE: join(scratch, "todos.json") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child[closed].destroy();
    const output = { stdout: "", stderr: "" };
    child.stdout.on("data", (chunk: Buffer) => (output.stdout += chunk));
    child.stderr.on("data", (chunk: Buffer) => (output.stderr += chunk));
    child.on("error", reject);
    child.on("close", (exitCode) => resolve({ exitCode, ...output }));
  });
}

test("todo list with its stdout closed prints no stack and exits 0", async () => {
  expect(await spawnClosed(todo, ["list"], "stdout")).toEqual({
    exitCode: 0,
    stdout: "",
    stderr: "",
  });
});

test("todo list with its stderr closed exits 0", async () => {
  expect((await spawnClosed(todo, ["list"], "stderr")).exitCode).toBe(0);
});

test("a not-found failure with its stderr closed still exits 3", async () => {
  expect((await spawnClosed(missing, ["show", "1"], "stderr")).exitCode).toBe(3);
});

test("a not-found read example passes pipe-closed", async () => {
  const { ran, failures } = await checkConformance({ command: [process.execPath, missing] });
  expect(failures).toEqual([]);
  expect(ran).toContain("pipe-closed");
});
