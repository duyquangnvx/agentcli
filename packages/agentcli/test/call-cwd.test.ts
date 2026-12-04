import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

import { tempDir } from "../../../scripts/temp-dir.ts";
import { createCli, defineCommand } from "../src/index.ts";

const inspect = defineCommand({
  description: "Open a file and say what it is.",
  input: z.object({ file: z.string().describe("Path to the file") }),
  positionals: ["file"],
  run: async ({ file }, ctx) => {
    const opened = await ctx.openFile(file);
    return { opened, text: await opened.text() };
  },
});

const cli = createCli({ name: "files", version: "1.0.0", commands: { inspect } });

test("a relative path given to ctx.openFile is read from the call's cwd and printed absolute there", async () => {
  const cwd = await tempDir("agentcli-cwd-");
  await writeFile(join(cwd, "note.txt"), "hello");
  const r = await cli.run(["inspect", "note.txt"], { cwd });
  expect(r.error).toBeUndefined();
  expect(JSON.parse(r.stdout)).toEqual({
    opened: { path: join(cwd, "note.txt"), size: 5, type: "text/plain" },
    text: "hello",
  });
});

test("a relative path the call's cwd does not hold fails FILE_NOT_FOUND, whatever process.cwd() holds", async () => {
  const cwd = await tempDir("agentcli-cwd-");
  const r = await cli.run(["inspect", "package.json"], { cwd });
  expect(r.error?.code).toBe("FILE_NOT_FOUND");
});

test("--input @file reads a relative file from the call's cwd", async () => {
  const cwd = await tempDir("agentcli-cwd-");
  await writeFile(join(cwd, "note.txt"), "from cwd");
  await writeFile(join(cwd, "input.json"), JSON.stringify({ file: "note.txt" }));
  const r = await cli.run(["inspect", "--input", "@input.json"], { cwd });
  expect(r.error).toBeUndefined();
  expect(JSON.parse(r.stdout)).toMatchObject({ text: "from cwd" });
});
