import { mkdir, readdir, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import { expect } from "vitest";

import { check, conform, exampleCalls, PASSING, SCHEMA, SPAWN_TEST_MS, test } from "./fake.ts";

const OUTPUT_FILE = {
  type: "object",
  properties: { path: { type: "string" }, size: { type: "integer" }, type: { type: "string" } },
  required: ["path", "size", "type"],
  additionalProperties: false,
};

const REF = { $ref: "#/$defs/OutputFile" };

const withShowOutput = (output: object) => ({
  ...SCHEMA,
  commands: SCHEMA.commands.map((c) =>
    c.command === "show" ? { ...c, output: { ...output, $defs: { OutputFile: OUTPUT_FILE } } } : c,
  ),
});

const SAVING = withShowOutput({
  type: "object",
  properties: {
    file: REF,
    maybe: { anyOf: [REF, { type: "null" }] },
    all: { type: "array", items: { description: "One of them", ...REF } },
    lookalike: { type: "object" },
  },
});

const save = (data: string) => `
const save = (name, content) => {
  const path = process.env.AGENTCLI_OUTPUT_DIR + "/" + process.pid + "-" + name;
  writeFileSync(path, content);
  return { path, size: Buffer.byteLength(content), type: "text/plain" };
};
const dir = process.env.AGENTCLI_OUTPUT_DIR;
mkdirSync(dir, { recursive: true });
if (argv[0] === "show") out(JSON.stringify(${data}));
else out("{}");`;

const savingBody = (data: string) =>
  `const { writeFileSync, mkdirSync, rmSync } = await import("node:fs");${save(data)}`;

test(
  "an Output File the schema places in the data passes when its file exists with its size",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
      savingBody(`{ file: save("a.txt", "hello"), maybe: null, all: [save("b.txt", "héllo")] }`),
      { schema: SAVING },
    );
    expect(failures).toEqual([]);
    expect(ran).toContain("output-file");
  },
  SPAWN_TEST_MS,
);

test(
  "an Output File whose file is missing, of another size, or not a readable file fails output-file, wherever the schema places it",
  async ({ at }) => {
    const { failures } = await check(
      at,
      savingBody(`(() => {
  const gone = save("gone.txt", "x");
  rmSync(gone.path);
  const folder = dir + "/" + process.pid + "-folder";
  mkdirSync(folder, { recursive: true });
  return {
    file: { ...save("a.txt", "hello"), size: 4 },
    maybe: gone,
    all: [save("ok.txt", "ok"), { path: folder, size: 0, type: "" }],
  };
})()`),
      { schema: SAVING },
    );
    const show = failures.filter((f) => f.check === "output-file");
    expect(show.map((f) => [f.argv, f.expected])).toEqual([
      [["show", "a b"], "the Output File at /file names a readable file of 4 bytes"],
      [["show", "a b"], "the Output File at /maybe names a readable file of 1 bytes"],
      [["show", "a b"], "the Output File at /all/1 names a readable file of 0 bytes"],
    ]);
    expect(show.map((f) => f.actual)).toEqual([
      expect.stringMatching(/^\/.*-a\.txt holds 5 bytes$/),
      expect.stringMatching(/^no file at \/.*-gone\.txt$/),
      expect.stringMatching(/^\/.*-folder is not a file$/),
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "a { path, size, type } the schema does not mark as an Output File is not checked",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
      savingBody(
        `{ file: save("a.txt", "a"), maybe: null, all: [], lookalike: { path: "/nowhere", size: 9, type: "" } }`,
      ),
      { schema: SAVING },
    );
    expect(failures).toEqual([]);
    expect(ran).toContain("output-file");
    const plain = await check(at, 'out(JSON.stringify({ path: "/nowhere", size: 9, type: "" }))');
    expect(plain.failures).toEqual([]);
    expect(plain.ran).not.toContain("output-file");
  },
  SPAWN_TEST_MS,
);

test(
  "an Output File that is not { path, size, type } fails output-file",
  async ({ at }) => {
    const { failures } = await check(
      at,
      'out(JSON.stringify(argv[0] === "show" ? { file: "/tmp/x", all: [] } : {}))',
      { schema: SAVING },
    );
    expect(failures).toEqual([
      {
        check: "output-file",
        argv: ["show", "a b"],
        expected: "an Output File { path, size, type } with an absolute path at /file",
        actual: '"/tmp/x"',
      },
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "stdout holding a NUL byte or bytes that are not UTF-8 fails stdout-binary",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
      `if (argv[0] === "show") process.stdout.write(Buffer.from([0x22, 0xff, 0x00, 0x22, 0x0a]));
else if (argv[0] === "make") out('"a' + String.fromCharCode(0) + 'b"');
else out("{}");`,
    );
    expect(failures.filter((f) => f.check === "stdout-binary")).toEqual([
      {
        check: "stdout-binary",
        argv: ["show", "a b"],
        expected: "UTF-8 text with no NUL byte on stdout",
        actual: "bytes that are not UTF-8",
      },
      {
        check: "stdout-binary",
        argv: ["make", "--dry-run"],
        expected: "UTF-8 text with no NUL byte on stdout",
        actual: "a NUL byte at character 2",
      },
    ]);
    expect(ran).toEqual(PASSING);
  },
  SPAWN_TEST_MS,
);

test(
  "a string of 30,000 characters in the data, or a base64 data: URL, fails content-in-data naming ctx.saveFile",
  async ({ at }) => {
    const { failures } = await check(
      at,
      `if (argv[0] === "show") out(JSON.stringify({ body: "x".repeat(30000) }));
else if (argv[0] === "make") out(JSON.stringify(["data:image/png;base64,iVBO"]));
else out("{}");`,
    );
    expect(failures.map((f) => [f.check, f.argv, f.actual])).toEqual([
      ["content-in-data", ["show", "a b"], "a string of 30000 characters at /body"],
      ["content-in-data", ["make", "--dry-run"], "a base64 data: URL at /0"],
    ]);
    expect(failures.every((f) => f.expected.includes("ctx.saveFile"))).toBe(true);
  },
  SPAWN_TEST_MS,
);

test(
  "every call of a run gets one AGENTCLI_OUTPUT_DIR of the testkit's own, which is gone afterwards, and nothing lands in the working folder",
  async ({ at }) => {
    const own = join(at.dir, "own");
    await mkdir(own);
    const body = `const { mkdirSync, writeFileSync } = await import("node:fs");
const dir = process.env.AGENTCLI_OUTPUT_DIR ?? ".fake/output";
mkdirSync(dir, { recursive: true });
writeFileSync(dir + "/" + process.pid + ".txt", "x");
out("{}");`;
    const { failures } = await conform({ command: await at.fake(body), cwd: own });
    expect(failures).toEqual([]);
    const dirs = new Set((await exampleCalls(at)).map((c) => c.env.AGENTCLI_OUTPUT_DIR));
    expect(dirs.size).toBe(1);
    const [dir = ""] = dirs;
    expect(isAbsolute(dir)).toBe(true);
    expect(dir.startsWith(own)).toBe(false);
    await expect(stat(dir)).rejects.toThrow(/ENOENT/);
    expect(await readdir(own)).toEqual([]);
  },
  SPAWN_TEST_MS,
);
