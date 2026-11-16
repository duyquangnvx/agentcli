import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import { z } from "zod";
import { cli } from "../example/cli.ts";
import { createCli, defineCommand } from "../src/index.ts";

let env: Record<string, string>;
beforeEach(async () => {
  env = {
    TODO_FILE: join(await mkdtemp(join(tmpdir(), "todo-")), "todos.json"),
  };
});
const run = (argv: string[], extra = {}) => cli.run(argv, { env, ...extra });

test("a dry run of a destructive command needs no --yes and changes nothing", async () => {
  await run(["add", "A"]);
  const r = await run(["remove", "1", "--dry-run"]);
  expect(r.exitCode).toBe(0);
  expect(r.envelope).toEqual({
    ok: true,
    dryRun: true,
    data: {
      remove: { id: 1, title: "A", priority: "medium", tags: [], done: false },
    },
  });
  expect((await run(["list"])).envelope?.data.total).toBe(1);
});

test("a dry run of a write command shows the change without saving it", async () => {
  const r = await run(["add", "B", "--dry-run"]);
  expect(r.envelope).toMatchObject({
    ok: true,
    dryRun: true,
    data: { create: { id: 1, title: "B" } },
  });
  expect((await run(["list"])).envelope?.data.total).toBe(0);
});

test("a dry run still reports errors the real call would hit", async () => {
  const r = await run(["done", "9", "--dry-run"]);
  expect(r.exitCode).toBe(3);
  expect(r.envelope?.error?.code).toBe("NOT_FOUND");
});

test("an untyped write command with only run never runs during a dry run", async () => {
  let ran = false;
  const loose = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      go: defineCommand({
        description: "x",
        input: z.object({}),
        examples: [{ input: {} }],
        effect: "write",
        run: () => (ran = true),
        // biome-ignore lint/suspicious/noExplicitAny: stands in for a JavaScript author, whom the types would stop.
      } as any),
    },
  });
  const r = await loose.run(["go", "--dry-run"]);
  expect(ran).toBe(false);
  expect(r.exitCode).toBe(1);
});

test("--dry-run on a read command is a usage error", async () => {
  const r = await run(["list", "--dry-run"]);
  expect(r.exitCode).toBe(2);
  expect(r.envelope?.error?.code).toBe("DRY_RUN_UNSUPPORTED");
});

test("help offers --dry-run only on commands that change state; --schema names the effect", async () => {
  expect((await run(["remove", "--help"])).stdout).toMatch(/--dry-run/);
  expect((await run(["list", "--help"])).stdout).not.toMatch(/--dry-run/);
  expect((await run(["--schema"])).envelope?.data.commands).toMatchObject([
    { command: "add", effect: "write" },
    { command: "list", effect: "read" },
    { command: "done", effect: "write" },
    { command: "remove", effect: "destructive" },
  ]);
});

test("--dry-run on a read command fails on that before input is checked", async () => {
  const r = await run(["list", "--limit", "0", "--dry-run"]);
  expect(r.envelope?.error?.code).toBe("DRY_RUN_UNSUPPORTED");
});
