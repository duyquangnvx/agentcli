import { open, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { expect, onTestFinished, test, vi } from "vitest";
import { z } from "zod";

import { tempDir } from "../../../scripts/temp-dir.ts";
import { BUG_HINT } from "../src/errors.ts";
import { createCli, defineCommand } from "../src/index.ts";

const scratch = (): Promise<string> => tempDir("agentcli-export-");

const Exported = z.object({
  count: z.number(),
  file: z.object({ path: z.string(), size: z.number(), type: z.string() }),
});

interface Item {
  readonly id: number;
  readonly name: string;
}

const PAGE = 3;

function itemsCli(total: number, calls: { limit: number; cursor?: string | undefined }[] = []) {
  const items = defineCommand({
    description: "List items.",
    input: z.object({}),
    output: z.array(z.object({ id: z.number(), name: z.string() })),
    list: { limit: PAGE },
    examples: [{ input: {} }],
    run: ({ limit, cursor }, ctx) => {
      calls.push({ limit, cursor });
      const offset = Number(cursor ?? 0);
      const end = Math.min(offset + limit, total);
      const page: Item[] = Array.from({ length: end - offset }, (_, i) => ({
        id: offset + i + 1,
        name: `item ${offset + i + 1}`,
      }));
      return end < total ? ctx.page(page, String(end)) : page;
    },
  });
  return createCli({ name: "x", version: "1.0.0", commands: { items } });
}

const linesOf = async (path: string): Promise<unknown[]> =>
  (await readFile(path, "utf8"))
    .split("\n")
    .filter((line) => line !== "")
    .map((line): unknown => JSON.parse(line));

test("--export writes every page as JSONL into the Output Folder and prints its count and file", async () => {
  const cwd = await scratch();
  const calls: { limit: number; cursor?: string | undefined }[] = [];
  const r = await itemsCli(7, calls).run(["items", "--export"], { cwd });
  expect(r.exitCode).toBe(0);
  const { count, file } = Exported.parse(r.data);
  expect(count).toBe(7);
  expect(dirname(file.path)).toBe(join(cwd, ".x", "output"));
  expect(basename(file.path)).toMatch(/^items-\d{8}T\d{6}Z-[a-z0-9]{4}\.jsonl$/);
  expect(file.type).toBe("application/jsonl");
  const text = await readFile(file.path, "utf8");
  expect(file.size).toBe(Buffer.byteLength(text));
  expect(text.endsWith("\n")).toBe(true);
  expect(await linesOf(file.path)).toEqual(
    [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id, name: `item ${id}` })),
  );
  expect(calls).toEqual([
    { limit: 3, cursor: undefined },
    { limit: 3, cursor: "3" },
    { limit: 3, cursor: "6" },
  ]);
  expect(r.next).toBeUndefined();
});

test("--export writes each item after --fields", async () => {
  const cwd = await scratch();
  const r = await itemsCli(4).run(["items", "--export", "--fields", "id"], { cwd });
  const { file } = Exported.parse(r.data);
  expect(await linesOf(file.path)).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]);
});

test("under --export --limit is the total: it stops there with next, the same export from its cursor into a new file", async () => {
  const cwd = await scratch();
  const calls: { limit: number; cursor?: string | undefined }[] = [];
  const cli = itemsCli(10, calls);
  const r = await cli.run(["items", "--export", "--limit", "5", "--fields", "id"], { cwd });
  expect(r.exitCode).toBe(0);
  const first = Exported.parse(r.data);
  expect(first.count).toBe(5);
  expect(await linesOf(first.file.path)).toEqual([1, 2, 3, 4, 5].map((id) => ({ id })));
  expect(calls).toEqual([
    { limit: 3, cursor: undefined },
    { limit: 2, cursor: "3" },
  ]);
  expect(r.next).toEqual({
    command: "x items --limit 5 --cursor 5 --export --fields id",
    cursor: "5",
  });
  const resumed = await cli.run(r.next?.command.split(" ").slice(1) ?? [], { cwd });
  const second = Exported.parse(resumed.data);
  expect(second.file.path).not.toBe(first.file.path);
  expect(await linesOf(second.file.path)).toEqual([6, 7, 8, 9, 10].map((id) => ({ id })));
  expect(await linesOf(first.file.path)).toHaveLength(5);
  expect(resumed.next).toBeUndefined();
});

test("--export writes at most 10000 items when --limit is not given", async () => {
  const cwd = await scratch();
  const r = await itemsCli(10_001).run(["items", "--export"], { cwd });
  expect(Exported.parse(r.data).count).toBe(10_000);
  expect(r.next).toEqual({ command: "x items --cursor 10000 --export", cursor: "10000" });
});

const Failed = z.object({
  export: z.object({ count: z.number(), path: z.string(), cursor: z.string().optional() }),
});

const flaky = (failAt: string | undefined) =>
  createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      items: defineCommand({
        description: "List items.",
        input: z.object({}),
        output: z.array(z.object({ id: z.number() })),
        list: { limit: 2 },
        errors: {
          RATE_LIMITED: { exit: "retryable", description: "Too many requests." },
        },
        examples: [{ input: {} }],
        run: ({ cursor, limit }, ctx) => {
          if (cursor === failAt) {
            throw ctx.fail("RATE_LIMITED", "Slow down.", {
              hint: "Wait a minute.",
              details: { retryAfter: 60 },
            });
          }
          const offset = Number(cursor ?? 0);
          const page = Array.from({ length: limit }, (_, i) => ({ id: offset + i + 1 }));
          return ctx.page(page, String(offset + limit));
        },
      }),
    },
  });

test("a page that fails ends the export with its own error and Exit Class, how far it got in details, and a hint that resumes", async () => {
  const cwd = await scratch();
  const r = await flaky("4").run(["items", "--export"], { cwd });
  expect(r.exitCode).toBe(4);
  const { path } = Failed.parse(r.error?.details).export;
  expect(r.error).toEqual({
    code: "RATE_LIMITED",
    message: "Slow down.",
    hint: "Wait a minute. Resume the export with: x items --cursor 4 --export",
    details: { retryAfter: 60, export: { count: 4, path, cursor: "4" } },
    retryable: true,
  });
  expect(dirname(path)).toBe(join(cwd, ".x", "output"));
  expect(await linesOf(path)).toEqual([1, 2, 3, 4].map((id) => ({ id })));
  expect(r.stdout).toBe("");
});

test("a page that returns the cursor it was called with stops the export as OUTPUT_INVALID, keeping the lines written before it", async () => {
  const cwd = await scratch();
  const calls: (string | undefined)[] = [];
  const items = defineCommand({
    description: "List items.",
    input: z.object({}),
    output: z.array(z.number()),
    list: { limit: 2 },
    examples: [{ input: {} }],
    run: ({ cursor }, ctx) => {
      calls.push(cursor);
      return cursor === undefined ? ctx.page([1, 2], "a") : ctx.page([3, 4], "a");
    },
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { items } });
  const r = await cli.run(["items", "--export"], { cwd });
  expect(r.exitCode).toBe(1);
  const { path } = Failed.parse(r.error?.details).export;
  expect(r.error).toEqual({
    code: "OUTPUT_INVALID",
    message:
      '"x items" returned the cursor it was called with, "a", so its export would never end.',
    hint: BUG_HINT,
    details: { export: { count: 2, path, cursor: "a" } },
    retryable: false,
  });
  expect(await linesOf(path)).toEqual([1, 2]);
  expect(calls).toEqual([undefined, "a"]);
});

test("empty pages that move the cursor on keep the export going", async () => {
  const cwd = await scratch();
  const items = defineCommand({
    description: "List items.",
    input: z.object({}),
    output: z.array(z.number()),
    list: { limit: 2 },
    examples: [{ input: {} }],
    run: ({ cursor }, ctx) => {
      const at = Number(cursor ?? 0);
      if (at === 3) return [7];
      return ctx.page([], String(at + 1));
    },
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { items } });
  const r = await cli.run(["items", "--export"], { cwd });
  expect(r.exitCode).toBe(0);
  const { count, file } = Exported.parse(r.data);
  expect(count).toBe(1);
  expect(await linesOf(file.path)).toEqual([7]);
});

test("a page that crashes fails INTERNAL with how far the export got and no resume line", async () => {
  const cwd = await scratch();
  const items = defineCommand({
    description: "List items.",
    input: z.object({}),
    output: z.array(z.number()),
    list: { limit: 2 },
    examples: [{ input: {} }],
    run: ({ cursor }, ctx) => {
      if (cursor !== undefined) throw new Error("boom");
      return ctx.page([1, 2], "2");
    },
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { items } });
  const r = await cli.run(["items", "--export"], { cwd });
  expect(r.exitCode).toBe(1);
  const { path } = Failed.parse(r.error?.details).export;
  expect(r.error).toEqual({
    code: "INTERNAL",
    message: "boom",
    details: { export: { count: 2, path, cursor: "2" } },
    retryable: false,
  });
  expect(await linesOf(path)).toEqual([1, 2]);
});

test("a first page that fails resumes with the same call and names the empty file", async () => {
  const cwd = await scratch();
  const r = await flaky(undefined).run(["items", "--export", "--limit", "7"], { cwd });
  expect(r.exitCode).toBe(4);
  const { export: progress } = Failed.parse(r.error?.details);
  expect(progress).toEqual({ count: 0, path: progress.path });
  expect(r.error?.hint).toBe("Wait a minute. Resume the export with: x items --limit 7 --export");
  expect(await readFile(progress.path, "utf8")).toBe("");
});

test.each([
  ["--per-page", ["items", "--export", "--per-page", "5"]],
  ["--page-size", ["items", "--page-size=5", "--export"]],
])(
  "%s under --export is a usage error whose hint says --limit is the total",
  async (flag, argv) => {
    const cwd = await scratch();
    const calls: { limit: number }[] = [];
    const r = await itemsCli(5, calls).run(argv, { cwd });
    expect(r.exitCode).toBe(2);
    expect(r.error).toMatchObject({
      code: "UNKNOWN_FLAG",
      message: `Unknown flag ${flag} for "x items".`,
      hint: `Under --export, --limit is the total number of items to write, and each page is the command's own size; drop ${flag}.`,
    });
    expect(calls).toEqual([]);
    expect(await readdir(cwd)).toEqual([]);
  },
);

test("--per-page without a typed --export, as with --export=false or --export in --input, gets the plain hint toward --limit", async () => {
  for (const argv of [
    ["items", "--export=false", "--per-page", "5"],
    ["items", "--input", "-", "--per-page", "5"],
  ]) {
    const r = await itemsCli(5).run(argv, { stdin: '{"export":true}' });
    expect(r.exitCode).toBe(2);
    expect(r.error).toMatchObject({
      code: "UNKNOWN_FLAG",
      message: 'Unknown flag --per-page for "x items".',
      hint: "Did you mean --limit?",
    });
  }
});

test("--max, --count and -n under --export still lead to --limit", async () => {
  for (const flag of ["--max", "--count", "-n"]) {
    const r = await itemsCli(5).run(["items", "--export", flag, "5"]);
    expect(r.exitCode).toBe(2);
    expect(r.error?.hint).toContain("--limit");
    expect(r.error?.hint).not.toContain("--export");
  }
});

test("--export writes into --output-dir, else AGENTCLI_OUTPUT_DIR, on a List Command that does not declare savesFiles", async () => {
  const cwd = await scratch();
  const flagged = await itemsCli(2).run(["items", "--export", "--output-dir", "out"], {
    cwd,
    env: { AGENTCLI_OUTPUT_DIR: "shared" },
  });
  expect(dirname(Exported.parse(flagged.data).file.path)).toBe(join(cwd, "out"));
  const fromEnv = await itemsCli(2).run(["items", "--export"], {
    cwd,
    env: { AGENTCLI_OUTPUT_DIR: "shared" },
  });
  expect(dirname(Exported.parse(fromEnv.data).file.path)).toBe(join(cwd, "shared"));
});

test("an Output Folder --export cannot write fails OUTPUT_NOT_WRITABLE before the first page", async () => {
  const cwd = await scratch();
  await writeFile(join(cwd, "taken"), "");
  const calls: { limit: number }[] = [];
  const r = await itemsCli(2, calls).run(["items", "--export", "--output-dir", "taken"], { cwd });
  expect(r.exitCode).toBe(5);
  expect(r.error?.code).toBe("OUTPUT_NOT_WRITABLE");
  expect(calls).toEqual([]);
});

test("a List Command without --export writes no file and makes no Output Folder", async () => {
  const cwd = await scratch();
  const r = await itemsCli(2).run(["items"], { cwd, env: { AGENTCLI_OUTPUT_DIR: "shared" } });
  expect(r.exitCode).toBe(0);
  expect(await readdir(cwd)).toEqual([]);
});

test.each([
  ["--output-dir", ["items", "--output-dir", "out"]],
  ["--no-export", ["items", "--output-dir", "out", "--no-export"]],
  ["--input", ["items", "--input", '{"outputDir":"out"}']],
])("--output-dir without --export on a List Command is a usage error (%s)", async (_how, argv) => {
  const cwd = await scratch();
  const calls: { limit: number }[] = [];
  const r = await itemsCli(2, calls).run(argv, { cwd });
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "INVALID_INPUT",
    message: '"x items" got --output-dir without --export.',
    hint: "--output-dir names where --export writes; add --export",
    details: { flag: "--output-dir" },
  });
  expect(calls).toEqual([]);
  expect(await readdir(cwd)).toEqual([]);
});

test("a List Command that declares savesFiles takes --output-dir without --export", async () => {
  const cwd = await scratch();
  const items = defineCommand({
    description: "List items.",
    input: z.object({}),
    output: z.array(z.number()),
    list: { limit: PAGE },
    savesFiles: true,
    examples: [{ input: {} }],
    run: () => [1],
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { items } });
  const r = await cli.run(["items", "--output-dir", "out"], { cwd });
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual([1]);
});

test("createCli rejects a List Command's example that gives outputDir without export", () => {
  const items = defineCommand({
    description: "List items.",
    input: z.object({}),
    output: z.array(z.number()),
    list: { limit: PAGE },
    // @ts-expect-error a List Command's example input has no outputDir in its type; a definition from JavaScript can still give one
    examples: [{ input: { outputDir: "out" } }],
    run: () => [],
  });
  expect(() => createCli({ name: "x", version: "1.0.0", commands: { items } })).toThrow(
    "--output-dir names where --export writes",
  );
});

test("help and --schema list --export, --output-dir and AGENTCLI_OUTPUT_DIR on every List Command", async () => {
  const cli = itemsCli(1);
  const help = (await cli.run(["items", "--help"])).stdout;
  expect(help).toMatch(/\n {2}--export +Write every page as JSONL into an Output File/);
  expect(help).toContain("--output-dir");
  expect(help).toContain("AGENTCLI_OUTPUT_DIR");
  const schema = z
    .object({
      input: z.object({ properties: z.record(z.string(), z.object({ type: z.string() })) }),
    })
    .parse((await cli.run(["items", "--schema"])).data);
  expect(schema.input.properties).toMatchObject({
    export: { type: "boolean" },
    outputDir: { type: "string" },
    limit: { type: "integer" },
  });
});

test("a List Command may not declare export or outputDir in its input", () => {
  for (const key of ["export", "outputDir"]) {
    const items = defineCommand({
      description: "List items.",
      input: z.object({ [key]: z.string().optional().describe("Mine") }),
      output: z.array(z.number()),
      list: { limit: PAGE },
      examples: [{ input: {} }],
      run: () => [],
    });
    expect(() => createCli({ name: "x", version: "1.0.0", commands: { items } })).toThrow(
      `items: Input field "${key}" is added by list; remove it from input.`,
    );
  }
});

const cancelling = (cancel: AbortController, abortAt: string) =>
  createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      items: defineCommand({
        description: "List items.",
        input: z.object({}),
        output: z.array(z.number()),
        list: { limit: 2 },
        examples: [{ input: {} }],
        run: ({ cursor }, ctx) => {
          if (cursor === abortAt) cancel.abort("SIGINT");
          return cursor === "4" ? [5] : ctx.page([1, 2], String(Number(cursor ?? 0) + 2));
        },
      }),
    },
  });

test.each([
  ["between pages", "2"],
  ["after the last page, before the file is published", "4"],
])("a cancelled export %s leaves nothing in the Output Folder", async (_when, abortAt) => {
  const cwd = await scratch();
  const cancel = new AbortController();
  const r = await cancelling(cancel, abortAt).run(["items", "--export", "--output-dir", "out"], {
    cwd,
    signal: cancel.signal,
  });
  expect(r.exitCode).toBe(130);
  expect(await readdir(join(cwd, "out"))).toEqual([]);
});

test("a disk write that fails half way through a page keeps only whole pages, each line whole JSON", async () => {
  const cwd = await scratch();
  const probe = await open(join(cwd, "probe"), "w");
  const handle: { writeFile: (data: string) => Promise<void> } = Object.getPrototypeOf(probe);
  await probe.close();
  const original = handle.writeFile;
  let writes = 0;
  const spy = vi.spyOn(handle, "writeFile").mockImplementation(async function (
    this: unknown,
    data: string,
  ) {
    writes += 1;
    if (writes === 1) return Reflect.apply(original, this, [data]);
    await Reflect.apply(original, this, [data.slice(0, data.length / 2)]);
    throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
  });
  onTestFinished(() => spy.mockRestore());
  const r = await itemsCli(7).run(["items", "--export", "--output-dir", "out"], { cwd });
  expect(r.exitCode).toBe(1);
  const progress = Failed.parse(r.error?.details).export;
  expect(progress).toEqual({ count: 3, path: progress.path, cursor: "3" });
  expect(await linesOf(progress.path)).toEqual([1, 2, 3].map((id) => ({ id, name: `item ${id}` })));
  expect((await readdir(join(cwd, "out"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

test("--export prints its count and file on a TTY, not the command's text", async () => {
  const cwd = await scratch();
  const items = defineCommand({
    description: "List items.",
    input: z.object({}),
    output: z.array(z.number()),
    list: { limit: PAGE },
    examples: [{ input: {} }],
    run: () => [1, 2],
    render: (numbers) => numbers.join(","),
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { items } });
  const r = await cli.run(["items", "--export"], { cwd, isTTY: true });
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toContain('"count": 2');
  expect(r.stdout).toContain('"type": "application/jsonl"');
});
