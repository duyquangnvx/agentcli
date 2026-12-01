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
