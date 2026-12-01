import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand, defineResource } from "../src/index.ts";

const gate = (seen: unknown[]) =>
  defineResource({
    requires: z.object({ level: z.array(z.string().min(1)).min(1) }),
    create: (ctx) => {
      seen.push(ctx.requires);
      return {};
    },
  });

test("create reads the Requirement the command states, through a Resource in between, and undefined when it states none", async () => {
  const seen: unknown[] = [];
  const used = gate(seen);
  const client = defineResource({ uses: { gate: used }, create: () => ({}) });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      strict: defineCommand({
        description: "Strict.",
        input: z.object({}),
        uses: { client },
        requires: [used.requiring({ level: ["high", "low"] })],
        run: () => ({}),
      }),
      loose: defineCommand({
        description: "Loose.",
        input: z.object({}),
        uses: { gate: used },
        run: () => ({}),
      }),
    },
  });
  expect((await cli.run(["strict"])).exitCode).toBe(0);
  expect((await cli.run(["loose"])).exitCode).toBe(0);
  expect(seen).toEqual([{ level: ["high", "low"] }, undefined]);
});

const cliWith = (command: ReturnType<typeof defineCommand>) => () =>
  createCli({ name: "x", version: "1.0.0", commands: { go: command } });

test("createCli refuses a Requirement on a Resource the command does not use, a second one on a Resource, and one the schema refuses", () => {
  const used = gate([]);
  const other = gate([]);
  const command = (requires: Parameters<typeof defineCommand>[0]["requires"]) =>
    defineCommand({
      description: "Go.",
      input: z.object({}),
      uses: { gate: used },
      requires,
      run: () => ({}),
    });
  expect(cliWith(command([other.requiring({ level: ["high"] })]))).toThrow(
    "go: requires[0] is on a Resource the command does not use",
  );
  expect(
    cliWith(command([used.requiring({ level: ["high"] }), used.requiring({ level: ["low"] })])),
  ).toThrow('go: requires[1] is a second Requirement on resource "gate"');
  expect(cliWith(command([used.requiring({ level: [] })]))).toThrow(
    'go: requires[0] on resource "gate" is refused',
  );
  expect(cliWith(command([used.requiring({ level: ["high"] })]))).not.toThrow();
});

test("createCli refuses two Resources' Requirements naming the same field, and a requires field that is not text", () => {
  const first = gate([]);
  const second = gate([]);
  const schemaFromJavaScript = z.object({ count: z.number() }) as unknown as z.ZodObject<{
    count: z.ZodString;
  }>;
  const loose = defineResource({ requires: schemaFromJavaScript, create: () => ({}) });
  expect(
    cliWith(
      defineCommand({
        description: "Go.",
        input: z.object({}),
        uses: { first, second },
        requires: [first.requiring({ level: ["a"] }), second.requiring({ level: ["b"] })],
        run: () => ({}),
      }),
    ),
  ).toThrow('go: requires[1]: resource "second" and resource "first" both require "level"');
  expect(
    cliWith(
      defineCommand({
        description: "Go.",
        input: z.object({}),
        uses: { loose },
        requires: [loose.requiring({ count: 1 as unknown as string })],
        run: () => ({}),
      }),
    ),
  ).toThrow(
    `go: requires[0]: resource "loose"'s requires has a field that is not a string or a list of strings`,
  );
});

test("help shows each required field under the description, and --schema the fields joined", async () => {
  const used = gate([]);
  const mode = defineResource({
    requires: z.object({ mode: z.enum(["read", "write"]) }),
    create: () => ({}),
  });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      go: defineCommand({
        description: "Go somewhere.",
        input: z.object({}),
        uses: { gate: used, mode },
        requires: [used.requiring({ level: ["high", "low"] }), mode.requiring({ mode: "write" })],
        run: () => ({}),
      }),
      stay: defineCommand({ description: "Stay.", input: z.object({}), run: () => ({}) }),
    },
  });
  const help = (await cli.run(["go", "--help"])).stdout;
  expect(help).toContain("\n\nGo somewhere.\nNeeds level: high low\nNeeds mode: write\n\n");
  expect((await cli.run(["go", "--schema"])).data).toMatchObject({
    requires: { level: ["high", "low"], mode: "write" },
  });
  expect((await cli.run(["stay", "--help"])).stdout).not.toContain("Needs");
  expect((await cli.run(["stay", "--schema"])).data).not.toHaveProperty("requires");
});

test("a write job states a Requirement on a Resource only its status command uses", async () => {
  const seen: unknown[] = [];
  const used = gate(seen);
  const check = defineCommand({
    description: "Check a job.",
    input: z.object({ id: z.string().describe("Job id") }),
    output: z.object({ done: z.boolean() }),
    uses: { gate: used },
    job: { done: (status) => status.done },
    run: () => ({ done: true }),
  });
  const start = defineCommand({
    description: "Start a job.",
    input: z.object({}),
    effect: "write",
    requires: [used.requiring({ level: ["high"] })],
    job: { resume: check },
    plan: () => ({}),
    apply: (_changes, ctx) => ctx.resume({ id: "1" }),
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { check, start } });
  expect((await cli.run(["start"])).exitCode).toBe(0);
  expect((await cli.run(["check", "--id", "1"])).exitCode).toBe(0);
  expect(seen).toEqual([{ level: ["high"] }, undefined]);
});
