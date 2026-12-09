import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand } from "../src/index.ts";

const configure = defineCommand({
  summary: "Return the settings it was called with.",
  input: z.object({
    set: z.record(z.string(), z.string()).optional().describe("Settings to change"),
    limits: z.record(z.string(), z.int()).optional().describe("Limits"),
    ratios: z.record(z.string(), z.number()).optional().describe("Ratios"),
    flags: z.record(z.string(), z.boolean()).optional().describe("Feature flags"),
    level: z
      .record(z.string(), z.enum(["low", "high"]))
      .optional()
      .describe("Levels"),
    nested: z
      .record(z.string(), z.object({ id: z.number() }))
      .optional()
      .describe("Nested"),
  }),
  output: z.record(z.string(), z.unknown()),
  effect: "write",
  examples: [{ input: { set: { name: "Tien Len" } } }],
  plan: (input) => input,
  apply: (changes) => changes,
});

const cli = createCli({ name: "x", version: "1.0.0", commands: { configure } });

const data = async (argv: string[]) => {
  const r = await cli.run(["configure", ...argv]);
  expect(r.error).toBeUndefined();
  return r.data;
};

test("a record flag repeats, each occurrence a key=value pair", async () => {
  expect(await data(["--set", "a=1", "--set", "b=2"])).toEqual({ set: { a: "1", b: "2" } });
});

test("a record flag splits a pair at its first =, and takes the value whole", async () => {
  expect(
    await data(["--set", "name=Tien Len,native_version=9", "--set", "eq=a=b", "--set", "empty="]),
  ).toEqual({ set: { name: "Tien Len,native_version=9", eq: "a=b", empty: "" } });
  expect(await data(["--set", " padded = x "])).toEqual({ set: { " padded ": " x " } });
});

test("a record flag takes a JSON object, and merges it with key=value pairs", async () => {
  expect(await data(["--set", '{"a":"1,2","b":"x"}', "--set", "c=3"])).toEqual({
    set: { a: "1,2", b: "x", c: "3" },
  });
});

test.each([
  ["two pairs", ["--set", "a=1", "--set", "a=2"]],
  ["a pair and a JSON object", ["--set", "a=1", "--set", '{"a":"2"}']],
])(
  "a record flag that gives one key twice fails as REPEATED_FLAG naming the key (%s)",
  async (_, argv) => {
    const r = await cli.run(["configure", ...argv]);
    expect(r.exitCode).toBe(2);
    expect(r.error).toMatchObject({
      code: "REPEATED_FLAG",
      message: '--set key "a" is given more than once for "x configure".',
      details: { flag: "--set", key: "a" },
    });
  },
);

test("a record flag's word with no = fails as INVALID_INPUT naming the flag and the key=value form", async () => {
  const r = await cli.run(["configure", "--set", "name"]);
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "INVALID_INPUT",
    message: 'Invalid input: --set: expects key=value, got "name".',
    hint: expect.stringContaining("--set key=value"),
  });
});

test("a record flag reads each value by its schema's kind, as a flag of that kind reads it", async () => {
  expect(
    await data([
      "--limits",
      "cpu=2",
      "--ratios",
      "a=-0.5",
      "--flags",
      "beta=true",
      "--flags",
      "old=false",
      "--level",
      "db=high",
    ]),
  ).toEqual({
    limits: { cpu: 2 },
    ratios: { a: -0.5 },
    flags: { beta: true, old: false },
    level: { db: "high" },
  });
});

test("a record flag's integer value outside the decimal form fails, naming the flag and the key", async () => {
  const r = await cli.run(["configure", "--limits", "cpu=0x2"]);
  expect(r.error).toMatchObject({
    code: "INVALID_INPUT",
    details: {
      issues: [
        {
          flag: "--limits",
          path: "limits.cpu",
          message: 'expects a whole number in decimal digits, got "0x2"',
        },
      ],
    },
  });
});

test("a record of objects takes only JSON, given once", async () => {
  expect(await data(["--nested", '{"a":{"id":1}}'])).toEqual({ nested: { a: { id: 1 } } });
  expect((await cli.run(["configure", "--nested", "a=1"])).error?.code).toBe("INVALID_JSON");
  const r = await cli.run([
    "configure",
    "--nested",
    '{"a":{"id":1}}',
    "--nested",
    '{"b":{"id":2}}',
  ]);
  expect(r.error).toMatchObject({
    code: "REPEATED_FLAG",
    hint: "Give --nested once, with every field in one JSON object.",
  });
});

const dryRunOf = async (input: unknown) =>
  (await cli.run(["configure", "--input", JSON.stringify(input), "--dry-run"])).dryRun?.command;

test("a dry run writes a record as one key=value pair per key", async () => {
  expect(await dryRunOf({ set: { a: "1,2", b: "x y" }, limits: { cpu: 2 } })).toBe(
    "x configure --set a=1,2 --set 'b=x y' --limits cpu=2",
  );
});

test.each([
  [{ "a=b": "1" }, `x configure --set '{"a=b":"1"}'`],
  [{ "{a": "1" }, `x configure --set '{"{a":"1"}'`],
  [{}, "x configure --set '{}'"],
])(
  "a dry run writes a record %j as one JSON object when pairs would not parse back",
  async (set, line) => {
    expect(await dryRunOf({ set })).toBe(line);
  },
);

test("help names a record flag by its pairs, and says each value is taken whole", async () => {
  const r = await cli.run(["configure", "--help"]);
  expect(r.stdout).toMatch(/--set <key=value>\.\.\. +Settings to change\n/);
  expect(r.stdout).toContain(
    "  --set, --limits, --ratios, --flags and --level each take several pairs: repeat it (--set a=1 --set b=2) or pass a JSON object; each value is taken whole, commas included.\n",
  );
  expect(r.stdout).toMatch(/--nested <object> +Nested\n/);
});

test("createCli refuses a record field as a positional, since one word holds only one pair", () => {
  const labels = defineCommand({
    summary: "Label.",
    input: z.object({ labels: z.record(z.string(), z.string()).describe("Labels") }),
    positionals: ["labels"],
    examples: [{ input: { labels: { a: "1" } } }],
    run: () => null,
  });
  expect(() => createCli({ name: "x", version: "1.0.0", commands: { labels } })).toThrow(
    'labels: Record positional "labels" takes key=value pairs only as a flag; remove it from positionals.',
  );
});
