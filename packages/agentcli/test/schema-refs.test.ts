import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand } from "../src/index.ts";

const HOLDER_ID = "urn:test:holder";

const withCommandsKeyedByIndex = (document: object): object =>
  "commands" in document && Array.isArray(document.commands)
    ? { ...document, commands: Object.fromEntries(document.commands.entries()) }
    : document;

function validatorInDocumentAt(document: unknown, pointer: string) {
  if (typeof document !== "object" || document === null) throw new Error("expected a document");
  const ajv = new Ajv2020({ strict: true });
  ajv.addSchema({ $id: HOLDER_ID, $defs: { document: withCommandsKeyedByIndex(document) } });
  const validate = ajv.getSchema(`${HOLDER_ID}#/$defs/document${pointer}`);
  if (!validate) throw new Error(`expected a schema at ${pointer} in the emitted document`);
  return validate;
}

const raw = defineCommand({
  description: "Print any JSON.",
  input: z.object({}),
  output: z.json(),
  examples: [{ input: {} }],
  run: () => ({ any: [1, "two", null] }),
});

interface Node {
  readonly name: string;
  readonly children: readonly Node[];
}
const node: z.ZodType<Node> = z.object({
  name: z.string(),
  get children() {
    return z.array(node);
  },
});

const plant = defineCommand({
  description: "Plant a tree.",
  input: z.object({ tree: node.describe("The tree to plant") }),
  examples: [{ input: { tree: { name: "root", children: [] } } }],
  run: ({ tree }) => tree,
});

const port = z.coerce.number().int().min(1).meta({ id: "Port", description: "A TCP port" });

const sync = defineCommand({
  description: "Sync with a server.",
  input: z.object({}),
  env: z.object({ PORT: port }),
  examples: [{ input: {} }],
  run: (_input, ctx) => ctx.env.PORT,
});

const cli = createCli({ name: "x", version: "1.2.3", commands: { raw, again: raw, plant, sync } });

test("<command> --schema embeds a recursive output whose $ref resolves to that output", async () => {
  const r = await cli.run(["raw", "--schema"]);
  const validate = validatorInDocumentAt(r.data, "/output");
  expect(validate({ any: [1, "two", null, { deep: [true] }] })).toBe(true);
  expect(validate({ bad: [() => 0] })).toBe(false);
  expect(r.data).toMatchObject({
    output: { $id: "tag:duyquangnvx.github.io,2026:x:1.2.3:raw:output" },
  });
});

test("--schema embeds each command's recursive output under its own $id", async () => {
  const r = await cli.run(["--schema"]);
  for (const index of [0, 1]) {
    const validate = validatorInDocumentAt(r.data, `/commands/${index}/output`);
    expect(validate([{ deep: [true] }])).toBe(true);
    expect(validate([() => 0])).toBe(false);
  }
});

test("<command> --schema embeds an input whose nested recursive type resolves within that input", async () => {
  const r = await cli.run(["plant", "--schema"]);
  const validate = validatorInDocumentAt(r.data, "/input");
  expect(validate({ tree: { name: "root", children: [{ name: "leaf", children: [] }] } })).toBe(
    true,
  );
  expect(validate({ tree: { name: "root", children: [{ name: "leaf" }] } })).toBe(false);
});

test("<command> --schema embeds an env whose shared definitions resolve within that env", async () => {
  const r = await cli.run(["sync", "--schema"]);
  const validate = validatorInDocumentAt(r.data, "/env");
  expect(validate({ PORT: 8080 })).toBe(true);
  expect(validate({ PORT: 0 })).toBe(false);
});

test("<command> --schema leaves a schema with no $ref without an $id", async () => {
  const r = await cli.run(["raw", "--schema"]);
  expect(r.data).toMatchObject({ input: { type: "object", properties: {} } });
  expect(r.data).not.toHaveProperty(["input", "$id"]);
});

test("<command> --schema percent-encodes a version that is not URI text in the $id", async () => {
  const odd = createCli({ name: "x", version: "1.0.0+build 2#a", commands: { raw } });
  const r = await odd.run(["raw", "--schema"]);
  expect(r.data).toMatchObject({
    output: { $id: "tag:duyquangnvx.github.io,2026:x:1.0.0%2Bbuild%202%23a:raw:output" },
  });
});

const host = z.string().min(1).meta({ id: "Host", description: "A host name" });

test.each([
  ["a string", host],
  ["anything", z.unknown().meta({ id: "Anything", description: "Any value" })],
])("createCli accepts an env variable whose $ref admits %s", async (_, variable) => {
  const connect = defineCommand({
    description: "Connect to a host.",
    input: z.object({}),
    env: z.object({ HOST: variable }),
    examples: [{ input: {} }],
    run: (_input, ctx) => ctx.env.HOST,
  });
  const app = createCli({ name: "x", version: "1.2.3", commands: { connect } });
  const r = await app.run(["connect"], { env: { HOST: "example.com" } });
  expect(r.data).toBe("example.com");
});

test("createCli refuses an env variable whose $ref rejects every string", () => {
  const wait = defineCommand({
    description: "Wait a while.",
    input: z.object({}),
    env: z.object({ DELAY: z.number().meta({ id: "Delay", description: "Seconds to wait" }) }),
    examples: [{ input: {} }],
    run: (_input, ctx) => ctx.env.DELAY,
  });
  expect(() => createCli({ name: "x", version: "1.2.3", commands: { wait } })).toThrow(
    'Env variable "DELAY" rejects every string',
  );
});

test("<command> --help shows the description of an input field written through a $ref", async () => {
  const ping = defineCommand({
    description: "Ping a host.",
    input: z.object({ host, mirror: host.describe("A mirror to ping as well") }),
    examples: [{ input: { host: "example.com", mirror: "example.org" } }],
    run: (input) => input,
  });
  const app = createCli({ name: "x", version: "1.2.3", commands: { ping } });
  const r = await app.run(["ping", "--help"], { isTTY: true });
  expect(r.stdout).toMatch(/--host <string>\s+A host name/);
  expect(r.stdout).toMatch(/--mirror <string>\s+A mirror to ping as well/);
});

test("a number flag written through a $ref parses its value as a number", async () => {
  const repeat = defineCommand({
    description: "Repeat n times.",
    input: z.object({ n: z.number().meta({ id: "Count", description: "How many times" }) }),
    examples: [{ input: { n: 2 } }],
    run: ({ n }) => n,
  });
  const app = createCli({ name: "x", version: "1.2.3", commands: { repeat } });
  const r = await app.run(["repeat", "--n", "3"]);
  expect(r.data).toBe(3);
});

const server = z.object({ name: z.string(), port: z.number() }).meta({ id: "Server" });

test("--fields rejects a path that an output written through a $ref rules out", async () => {
  const show = defineCommand({
    description: "Show the server.",
    input: z.object({}),
    output: server,
    examples: [{ input: {} }],
    run: () => ({ name: "main", port: 80 }),
  });
  const app = createCli({ name: "x", version: "1.2.3", commands: { show } });
  expect((await app.run(["show", "--fields", "port"])).data).toEqual({ port: 80 });
  const r = await app.run(["show", "--fields", "host"]);
  expect(r.error).toMatchObject({ code: "UNKNOWN_FIELD", details: { valid: ["name", "port"] } });
});

const namedNode: z.ZodType<Node> = z
  .object({
    name: z.string(),
    get children() {
      return z.array(namedNode);
    },
  })
  .meta({ id: "Tree" });

test.each([
  ["anonymous", node],
  ["named", namedNode],
])(
  "--fields selects within a recursive %s output and rejects a path it rules out",
  async (_, tree) => {
    const grow = defineCommand({
      description: "Grow a tree.",
      input: z.object({}),
      output: tree,
      examples: [{ input: {} }],
      run: () => ({ name: "root", children: [{ name: "leaf", children: [] }] }),
    });
    const app = createCli({ name: "x", version: "1.2.3", commands: { grow } });
    const picked = await app.run(["grow", "--fields", "children.children.name"]);
    expect(picked.data).toEqual({ children: [{ children: [] }] });
    const r = await app.run(["grow", "--fields", "age"]);
    expect(r.error).toMatchObject({
      code: "UNKNOWN_FIELD",
      details: { valid: ["name", "children"] },
    });
  },
);

const elsewhere = z.string().meta({ $ref: "other.json#/Url", description: "A URL" });

test.each([
  ["input", { input: z.object({ url: elsewhere }) }, "Reading the flags or variables of a command"],
  [
    "output",
    { input: z.object({}), output: z.object({ url: elsewhere }) },
    "Reading the paths --fields can select",
  ],
  [
    "env",
    { input: z.object({}), env: z.object({ URL: elsewhere }) },
    "Reading the flags or variables of a command",
  ],
])("createCli throws naming a $ref in an %s that does not resolve", (_, schemas, reader) => {
  const page = defineCommand({
    description: "Load a page.",
    ...schemas,
    examples: [{ input: {} }],
    run: () => ({ url: "https://example.com" }),
  });
  expect(() => createCli({ name: "x", version: "1.2.3", commands: { page } })).toThrow(
    `${reader}: the $ref "other.json#/Url" does not resolve`,
  );
});
