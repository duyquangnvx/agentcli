import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join } from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

import { tempDir } from "../../../scripts/temp-dir.ts";
import {
  createCli,
  defineCommand,
  outputFile,
  type SaveData,
  type SaveFileContext,
  type SaveFileOptions,
} from "../src/index.ts";
import { testDenyingByMode, testWithFileModes } from "./platform.ts";

const scratch = (): Promise<string> => tempDir("agentcli-save-");

const Rendered = z.object({ note: outputFile });

const render = defineCommand({
  description: "Render a note.",
  input: z.object({ text: z.string().describe("The note's text") }),
  output: Rendered,
  savesFiles: true,
  async run(input, ctx) {
    return { note: await ctx.saveFile(input.text, { type: "text/plain" }) };
  },
});

const cli = createCli({ name: "notes", version: "1.0.0", commands: { note: { render } } });

const NAME = /^note-render-\d{8}T\d{6}Z-[a-z0-9]{4}\.txt$/;

test("saveFile writes into .<bin>/output/ in the working folder and prints the file as { path, size, type }", async () => {
  const cwd = await scratch();
  const r = await cli.run(["note", "render", "--text", "hello"], { cwd });
  expect(r.exitCode).toBe(0);
  const { note } = Rendered.parse(r.data);
  expect(isAbsolute(note.path)).toBe(true);
  expect(dirname(note.path)).toBe(join(cwd, ".notes", "output"));
  expect(basename(note.path)).toMatch(NAME);
  expect(note).toEqual({ path: note.path, size: 5, type: "text/plain" });
  expect(await readFile(note.path, "utf8")).toBe("hello");
});

test("the default Output Folder holds a .gitignore of * and leaves the working folder's own .gitignore alone", async () => {
  const cwd = await scratch();
  await writeFile(join(cwd, ".gitignore"), "node_modules\n");
  await cli.run(["note", "render", "--text", "a"], { cwd });
  await cli.run(["note", "render", "--text", "b"], { cwd });
  expect(await readFile(join(cwd, ".notes", "output", ".gitignore"), "utf8")).toBe("*\n");
  expect(await readdir(join(cwd, ".notes"))).toEqual(["output"]);
  expect(await readFile(join(cwd, ".gitignore"), "utf8")).toBe("node_modules\n");
});

test("two calls write two files", async () => {
  const cwd = await scratch();
  const first = Rendered.parse((await cli.run(["note", "render", "--text", "a"], { cwd })).data);
  const second = Rendered.parse((await cli.run(["note", "render", "--text", "b"], { cwd })).data);
  expect(first.note.path).not.toBe(second.note.path);
  expect(await readFile(first.note.path, "utf8")).toBe("a");
});

test("--output-dir writes into the folder it names, a relative one counted from the working folder, with no .gitignore", async () => {
  const cwd = await scratch();
  const r = await cli.run(["note", "render", "--text", "hi", "--output-dir", "out/notes"], { cwd });
  const { note } = Rendered.parse(r.data);
  expect(dirname(note.path)).toBe(join(cwd, "out", "notes"));
  expect(await readdir(join(cwd, "out", "notes"))).toEqual([basename(note.path)]);
});

test("AGENTCLI_OUTPUT_DIR writes straight into its folder, a relative one counted from the working folder", async () => {
  const cwd = await scratch();
  const r = await cli.run(["note", "render", "--text", "hi"], {
    cwd,
    env: { AGENTCLI_OUTPUT_DIR: "shared" },
  });
  const { note } = Rendered.parse(r.data);
  expect(dirname(note.path)).toBe(join(cwd, "shared"));
  expect(await readdir(join(cwd, "shared"))).toEqual([basename(note.path)]);
  expect(await readdir(cwd)).toEqual(["shared"]);
});

test("AGENTCLI_OUTPUT_DIR is also read from the env file, under the environment", async () => {
  const cwd = await scratch();
  const envFile = join(await scratch(), "env");
  await writeFile(envFile, "AGENTCLI_OUTPUT_DIR=from-file\n");
  const fromFile = await cli.run(["note", "render", "--text", "hi"], { cwd, envFile });
  expect(dirname(Rendered.parse(fromFile.data).note.path)).toBe(join(cwd, "from-file"));
  const fromEnv = await cli.run(["note", "render", "--text", "hi"], {
    cwd,
    envFile,
    env: { AGENTCLI_OUTPUT_DIR: "from-env" },
  });
  expect(dirname(Rendered.parse(fromEnv.data).note.path)).toBe(join(cwd, "from-env"));
});

test("a command that saves files and declares AGENTCLI_OUTPUT_DIR with another schema is a createCli issue", () => {
  const clash = defineCommand({
    description: "Clash.",
    input: z.object({}),
    env: z.object({ AGENTCLI_OUTPUT_DIR: z.string().describe("Mine, required") }),
    savesFiles: true,
    run: () => null,
  });
  expect(() => createCli({ name: "notes", version: "1.0.0", commands: { clash } })).toThrow(
    'clash: Env variable "AGENTCLI_OUTPUT_DIR" is declared with two different schemas; export one schema and reuse it.',
  );
});

test("--output-dir wins over AGENTCLI_OUTPUT_DIR", async () => {
  const cwd = await scratch();
  const elsewhere = await scratch();
  const r = await cli.run(["note", "render", "--text", "hi", "--output-dir", elsewhere], {
    cwd,
    env: { AGENTCLI_OUTPUT_DIR: "shared" },
  });
  expect(dirname(Rendered.parse(r.data).note.path)).toBe(elsewhere);
  expect(await readdir(cwd)).toEqual([]);
});

test("help and --schema list --output-dir and AGENTCLI_OUTPUT_DIR", async () => {
  const help = await cli.run(["note", "render", "--help"]);
  expect(help.stdout).toContain("--output-dir");
  expect(help.stdout).toContain("AGENTCLI_OUTPUT_DIR");
  const schema = await cli.run(["note", "render", "--schema"]);
  expect(schema.stdout).toContain('"outputDir"');
  expect(schema.stdout).toContain('"AGENTCLI_OUTPUT_DIR"');
});

test("a command that does not declare savesFiles has no --output-dir and no AGENTCLI_OUTPUT_DIR", async () => {
  const plain = defineCommand({
    description: "Show.",
    input: z.object({}),
    run: () => null,
  });
  const other = createCli({ name: "notes", version: "1.0.0", commands: { plain } });
  const help = await other.run(["plain", "--help"]);
  expect(help.stdout).not.toContain("--output-dir");
  expect(help.stdout).not.toContain("AGENTCLI_OUTPUT_DIR");
  const r = await other.run(["plain", "--output-dir", "x"]);
  expect(r.error?.code).toBe("UNKNOWN_FLAG");
});

test("ctx has saveFile only when the command declares savesFiles, and a cast past that fails INTERNAL", async () => {
  const cwd = await scratch();
  const sneaky = defineCommand({
    description: "Save without declaring it.",
    input: z.object({}),
    async run(_input, ctx) {
      // @ts-expect-error a command without savesFiles has no saveFile
      ctx.saveFile;
      const cast = ctx as unknown as SaveFileContext;
      return cast.saveFile("x");
    },
  });
  const other = createCli({ name: "notes", version: "1.0.0", commands: { sneaky } });
  const r = await other.run(["sneaky"], { cwd });
  expect(r.exitCode).toBe(1);
  expect(r.error).toMatchObject({
    code: "INTERNAL",
    message: expect.stringContaining("savesFiles: true"),
  });
  expect(await readdir(cwd)).toEqual([]);
});

test("a List Command that saves files has both page and saveFile on ctx", async () => {
  const cwd = await scratch();
  const pages = defineCommand({
    description: "Save each item.",
    input: z.object({}),
    output: z.array(outputFile),
    list: { limit: 1 },
    savesFiles: true,
    run: async (_input, ctx) => ctx.page([await ctx.saveFile("one")], "1"),
  });
  const other = createCli({ name: "notes", version: "1.0.0", commands: { pages } });
  const r = await other.run(["pages", "--output-dir", "out"], { cwd });
  expect(r.next?.command).toBe("notes pages --cursor 1 --output-dir out");
  expect(await readdir(join(cwd, "out"))).toHaveLength(1);
});

test("--schema publishes each outputFile as a $ref to the OutputFile definition, a described or nullable one included", async () => {
  const many = defineCommand({
    description: "Save several.",
    input: z.object({}),
    output: z.object({
      main: outputFile.describe("The main file"),
      extra: outputFile.nullable(),
      all: z.array(outputFile),
    }),
    savesFiles: true,
    run: () => {
      throw new Error("--schema runs no command");
    },
  });
  const other = createCli({ name: "notes", version: "1.0.0", commands: { many } });
  const r = await other.run(["many", "--schema"]);
  const ref = { $ref: "#/$defs/OutputFile" };
  expect(r.data).toMatchObject({
    output: {
      properties: {
        main: { ...ref, description: "The main file" },
        extra: { anyOf: [ref, { type: "null" }] },
        all: { items: ref },
      },
      $defs: { OutputFile: { required: ["path", "size", "type"] } },
    },
  });
});

const refused = (): never => {
  throw new Error("createCli refuses the command");
};
const lookalike = () => z.object({ x: z.string() }).meta({ id: "OutputFile" });

test.each([
  [
    "output",
    defineCommand({
      description: "Clash.",
      input: z.object({}),
      output: z.object({ file: lookalike() }),
      run: refused,
    }),
  ],
  [
    "output beside outputFile",
    defineCommand({
      description: "Clash.",
      input: z.object({}),
      output: z.object({ file: outputFile, other: lookalike() }),
      run: refused,
    }),
  ],
  [
    "input",
    defineCommand({
      description: "Clash.",
      input: z.object({ spec: z.json().meta({ id: "OutputFile" }) }),
      run: refused,
    }),
  ],
  [
    "env",
    defineCommand({
      description: "Clash.",
      input: z.object({}),
      env: z.object({ SPEC: z.string().meta({ id: "OutputFile" }) }),
      run: refused,
    }),
  ],
])("a schema of its own with the id OutputFile in %s is a createCli issue", (role, clash) => {
  expect(() => createCli({ name: "notes", version: "1.0.0", commands: { clash } })).toThrow(
    `The schema id "OutputFile" is outputFile's, but ${role.split(" ")[0] ?? ""} gives it`,
  );
});

test("an input field named outputDir on a command that saves files is a createCli issue", () => {
  const clash = defineCommand({
    description: "Clash.",
    input: z.object({ outputDir: z.string().describe("Mine") }),
    savesFiles: true,
    run: () => null,
  });
  expect(() => createCli({ name: "notes", version: "1.0.0", commands: { clash } })).toThrow(
    'Input field "outputDir" is added by savesFiles',
  );
});

const Exported = z.object({ file: outputFile });

const exportOf = (data: () => SaveData, options?: SaveFileOptions) =>
  createCli({
    name: "notes",
    version: "1.0.0",
    commands: {
      export: defineCommand({
        description: "Export.",
        input: z.object({}),
        output: Exported,
        savesFiles: true,
        run: async (_input, ctx) => ({ file: await ctx.saveFile(data(), options) }),
      }),
    },
  });

interface Saved {
  readonly data: () => SaveData;
  readonly options?: SaveFileOptions;
  readonly type: string;
  readonly extension: string;
  readonly size: number;
}

test.each<[string, Saved]>([
  [
    "a Blob keeps its type",
    {
      data: () => new Blob(["<svg/>"], { type: "image/svg+xml" }),
      type: "image/svg+xml",
      extension: ".svg",
      size: 6,
    },
  ],
  [
    "bytes take the extension their type names",
    {
      data: () => new Uint8Array([1, 2, 3]),
      options: { type: "image/png" },
      type: "image/png",
      extension: ".png",
      size: 3,
    },
  ],
  [
    "an extension names the type",
    {
      data: () => "a,b",
      options: { extension: "csv" },
      type: "text/csv",
      extension: ".csv",
      size: 3,
    },
  ],
  [
    "nothing known gives no type and no extension",
    { data: () => new Uint8Array([1]), type: "", extension: "", size: 1 },
  ],
  [
    "a stream is written as it yields",
    {
      data: () => new Blob(["one", "two"]).stream(),
      options: { type: "text/plain" },
      type: "text/plain",
      extension: ".txt",
      size: 6,
    },
  ],
])("%s", async (_name, { data, options, type, extension, size }) => {
  const cwd = await scratch();
  const r = await exportOf(data, options).run(["export"], { cwd });
  const { file } = Exported.parse(r.data);
  expect({ type: file.type, extension: extname(file.path), size: file.size }).toEqual({
    type,
    extension,
    size,
  });
  expect((await stat(file.path)).size).toBe(size);
});

test("a stream that fails leaves no file and fails the call with its error", async () => {
  const cwd = await scratch();
  const failing = (): ReadableStream<Uint8Array> =>
    new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.error(new Error("the server hung up"));
      },
    });
  const r = await exportOf(failing).run(["export"], { cwd });
  expect(r.error).toMatchObject({ code: "INTERNAL", message: "the server hung up" });
  expect(await readdir(join(cwd, ".notes", "output"))).toEqual([".gitignore"]);
});

test("a call cancelled while saveFile writes leaves no file and ends cancelled", async () => {
  const cwd = await scratch();
  const cancel = new AbortController();
  const stalling = (): ReadableStream<Uint8Array> =>
    new ReadableStream({
      pull(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        cancel.abort("SIGINT");
        return new Promise(() => undefined);
      },
    });
  const r = await exportOf(stalling).run(["export"], { cwd, signal: cancel.signal });
  expect(r.exitCode).toBe(130);
  expect(await readdir(join(cwd, ".notes", "output"))).toEqual([".gitignore"]);
});

const NOT_WRITABLE = {
  code: "OUTPUT_NOT_WRITABLE",
  hint: expect.stringMatching(/AGENTCLI_OUTPUT_DIR.*--output-dir/),
};

test("a folder that cannot be made fails exit 5 OUTPUT_NOT_WRITABLE naming it, before the command runs", async () => {
  const cwd = await scratch();
  await writeFile(join(cwd, "taken"), "a file");
  let ran = false;
  const taken = exportOf(() => {
    ran = true;
    return "x";
  });
  const r = await taken.run(["export", "--output-dir", "taken/out"], { cwd });
  expect(r.exitCode).toBe(5);
  expect(r.error).toMatchObject({
    ...NOT_WRITABLE,
    message: expect.stringContaining(join(cwd, "taken", "out")),
  });
  expect(ran).toBe(false);
});

const renderAndUpload = (onPlan: () => void) =>
  createCli({
    name: "notes",
    version: "1.0.0",
    commands: {
      render: defineCommand({
        description: "Render and upload.",
        input: z.object({}),
        output: Exported,
        effect: "write",
        savesFiles: true,
        plan: () => {
          onPlan();
          return null;
        },
        apply: async (_changes, ctx) => ({ file: await ctx.saveFile("x") }),
      }),
    },
  });

testDenyingByMode(
  "a folder the call may not write fails OUTPUT_NOT_WRITABLE in a dry run too, before plan",
  async () => {
    const cwd = await scratch();
    const locked = join(cwd, "locked");
    await mkdir(locked, { mode: 0o500 });
    let planned = false;
    const r = await renderAndUpload(() => {
      planned = true;
    }).run(["render", "--dry-run"], { cwd, env: { AGENTCLI_OUTPUT_DIR: locked } });
    expect(r.exitCode).toBe(5);
    expect(r.error).toMatchObject({ ...NOT_WRITABLE, message: expect.stringContaining(locked) });
    expect(planned).toBe(false);
  },
);

test("a dry run hands back the call with its --output-dir", async () => {
  const cwd = await scratch();
  const r = await renderAndUpload(() => undefined).run(
    ["render", "--output-dir", "out", "--dry-run"],
    { cwd },
  );
  expect(r.dryRun?.command).toBe("notes render --output-dir out");
});

test("saving a file leaves a read command a read: it takes no --dry-run", async () => {
  const r = await cli.run(["note", "render", "--text", "x", "--dry-run"]);
  expect(r.error?.code).toBe("DRY_RUN_UNSUPPORTED");
});

testWithFileModes("an Output File is 0600 and the folders made for it 0700", async () => {
  const cwd = await scratch();
  const { note } = Rendered.parse((await cli.run(["note", "render", "--text", "x"], { cwd })).data);
  const mode = async (path: string): Promise<number> => (await stat(path)).mode & 0o777;
  expect(await mode(note.path)).toBe(0o600);
  expect(await mode(join(cwd, ".notes"))).toBe(0o700);
  expect(await mode(join(cwd, ".notes", "output"))).toBe(0o700);
});

const reportStatus = defineCommand({
  description: "Show a report, saving it once it is ready.",
  input: z.object({ id: z.string().describe("The report's id") }),
  output: z.object({ id: z.string(), outputDir: z.string().optional() }),
  savesFiles: true,
  job: { done: () => true },
  examples: [{ input: { id: "r1" } }],
  run: (input) => input,
});

test("an input field named outputDir on a write job whose status command saves files is a createCli issue", () => {
  const start = defineCommand({
    description: "Start a report.",
    input: z.object({ outputDir: z.string().describe("Mine") }),
    effect: "write",
    job: { resume: reportStatus },
    plan: () => null,
    apply: (_changes, ctx) => ctx.resume({ id: "r1" }),
  });
  expect(() =>
    createCli({
      name: "notes",
      version: "1.0.0",
      commands: { report: { status: reportStatus, start } },
    }),
  ).toThrow('report start: Input field "outputDir" is added by savesFiles; remove it from input.');
});

test("a status command's run gets no outputDir, whether called itself or through the write job that resumes it", async () => {
  const start = defineCommand({
    description: "Start a report.",
    input: z.object({}),
    effect: "write",
    job: { resume: reportStatus },
    plan: () => null,
    apply: (_changes, ctx) => ctx.resume({ id: "r1" }),
  });
  const reports = createCli({
    name: "notes",
    version: "1.0.0",
    commands: { report: { status: reportStatus, start } },
  });
  const cwd = await scratch();
  const direct = await reports.run(["report", "status", "--id", "r1", "--output-dir", "out"], {
    cwd,
  });
  const resumed = await reports.run(["report", "start", "--output-dir", "out"], { cwd });
  expect(direct.data).toEqual({ id: "r1" });
  expect(resumed.data).toEqual({ id: "r1" });
});

test("an input field named outputDir on a List Command that saves files is one createCli issue", () => {
  const items = defineCommand({
    description: "List items.",
    input: z.object({ outputDir: z.string().optional().describe("Mine") }),
    output: z.array(z.number()),
    list: { limit: 10 },
    savesFiles: true,
    examples: [{ input: {} }],
    run: () => [],
  });
  expect(() => createCli({ name: "notes", version: "1.0.0", commands: { items } })).toThrow(
    new Error(
      'Invalid command definitions:\n  items: Input field "outputDir" is added by list; remove it from input.',
    ),
  );
});
