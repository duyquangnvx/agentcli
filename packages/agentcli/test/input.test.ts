import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand } from "../src/index.ts";

const add = defineCommand({
  description: "Add a todo.",
  input: z.object({
    title: z.string().describe("What to do"),
    priority: z.enum(["low", "medium", "high"]).default("medium").describe("Urgency"),
    tags: z.array(z.string()).default([]).describe("Labels"),
  }),
  positionals: ["title"],
  examples: [{ input: { title: "Buy milk" } }],
  run: (input) => input,
});

const cli = createCli({ name: "todo", version: "1.0.0", commands: { add } });

const scratchFile = async (name: string, content: string): Promise<string> => {
  const path = join(await mkdtemp(join(tmpdir(), "agentcli-input-")), name);
  await writeFile(path, content);
  return path;
};

test("--input @file supplies the input, and an explicit flag overrides its field", async () => {
  const file = await scratchFile(
    "input.json",
    JSON.stringify({ title: "From file", priority: "low", tags: ["a"] }),
  );
  const r = await cli.run(["add", "--input", `@${file}`, "--priority", "high"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toEqual({ title: "From file", priority: "high", tags: ["a"] });
});

test("--input - reads the JSON from stdin, quotes and escapes included", async () => {
  const title = "Say \"hi\"\\n and 'bye'";
  const r = await cli.run(["add", "--input", "-"], { stdin: JSON.stringify({ title }) });
  expect(r.data).toEqual({ title, priority: "medium", tags: [] });
});

test("--input - with stdin a terminal fails at once with STDIN_IS_TTY and points to @file", async () => {
  const r = await cli.run(["add", "--input", "-"]);
  expect(r.exitCode).toBe(2);
  expect(r.error?.code).toBe("STDIN_IS_TTY");
  expect(r.error?.hint).toMatch(/--input @file\.json/);
});

test("--input with a key the command does not take fails UNKNOWN_FLAG", async () => {
  const r = await cli.run(["add", "--input", "-"], { stdin: '{"titel":"x"}' });
  expect(r.exitCode).toBe(2);
  expect(r.error?.code).toBe("UNKNOWN_FLAG");
  expect(r.error?.message).toMatch(/titel/);
});

test("--input @file that does not exist fails exit 2 INVALID_INPUT saying not found", async () => {
  const r = await cli.run(["add", "--input", "@/no/such/input.json"]);
  expect(r.exitCode).toBe(2);
  expect(r.error?.code).toBe("INVALID_INPUT");
  expect(r.error?.message).toMatch(/not found: \/no\/such\/input\.json/);
});

test("--input @directory fails exit 2 naming EISDIR, not not found", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentcli-input-"));
  const r = await cli.run(["add", "--input", `@${dir}`]);
  expect(r.exitCode).toBe(2);
  expect(r.error?.code).toBe("INVALID_INPUT");
  expect(r.error?.message).toMatch(/EISDIR/);
  expect(r.error?.message).not.toMatch(/not found/);
});

test("--input that is not a JSON object fails exit 2", async () => {
  expect((await cli.run(["add", "--input", "-"], { stdin: "{" })).error?.code).toBe("INVALID_JSON");
  expect((await cli.run(["add", "--input", "-"], { stdin: "[]" })).error?.code).toBe(
    "INVALID_INPUT",
  );
});

test("the parser still takes inline JSON", async () => {
  const r = await cli.run(["add", "--input", '{"title":"Inline"}']);
  expect(r.data).toEqual({ title: "Inline", priority: "medium", tags: [] });
});

test("invalid input names every bad flag, hints the usage line and lists the issues", async () => {
  const r = await cli.run(["add", "--priority", "urgent"]);
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "INVALID_INPUT",
    message: expect.stringMatching(/--title: required/),
    hint: 'Usage: todo add <title> [flags]. Run "todo add --help" for flags and examples.',
    details: { issues: [{ flag: "--title" }, { flag: "--priority" }] },
  });
});

test("the input schema's defaults are applied", async () => {
  expect((await cli.run(["add", "Buy milk"])).data).toEqual({
    title: "Buy milk",
    priority: "medium",
    tags: [],
  });
});

test("help describes --input as from @file or stdin and never shows inline JSON", async () => {
  const help = (await cli.run(["add", "--help"])).stdout;
  expect(help).toMatch(/--input <value> {2,}Whole input as JSON from @file or - \(stdin\)/);
  expect(help).not.toMatch(/--input '/);
  expect((await cli.run([])).stdout).toMatch(/--input <value> {2,}Whole input as JSON from @file/);
});
