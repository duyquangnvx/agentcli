import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { checkConformance } from "@duyquangnvx/agentcli/testkit";
import { expect, test } from "vitest";

const todo = fileURLToPath(new URL("../src/todo.ts", import.meta.url));
const fixture = fileURLToPath(new URL("./fixtures/todos.json", import.meta.url));
const CONFORMANCE_TIMEOUT_MS = 60_000;

// oxlint-disable-next-line vitest/no-disabled-tests -- checkConformance rejects win32, as the testkit reference states.
const testWithTestkit = test.skipIf(process.platform === "win32");

testWithTestkit(
  "the example CLI passes every check, with setup and update skipped",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "todo-conformance-"));
    try {
      const store = join(dir, "todos.json");
      await copyFile(fixture, store);
      const { ran, failures } = await checkConformance({
        command: [process.execPath, "--conditions=source", todo],
        skip: ["setup", "update"],
        env: { TODO_FILE: store },
      });
      expect(failures).toEqual([]);
      expect(ran).toEqual([
        "deadline",
        "output-limit",
        "schema",
        "help",
        "version",
        "stdout-json",
        "stdout-binary",
        "content-in-data",
        "output-file",
        "error-line",
        "internal-error",
        "undeclared-code",
        "no-ansi",
        "usage-exit",
        "stdin-closed",
        "pipe-closed",
        "list-limit",
        "destructive-guard",
        "framework-line-first",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  CONFORMANCE_TIMEOUT_MS,
);
