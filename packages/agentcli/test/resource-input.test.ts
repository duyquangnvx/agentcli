import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand, defineResource } from "../src/index.ts";

const tenant = (seen: unknown[]) =>
  defineResource({
    input: z.object({ tenant: z.string().optional().describe("The tenant to act as") }),
    create: (ctx) => {
      const name: string | undefined = ctx.input.tenant;
      seen.push({ tenant: name, effect: ctx.effect });
      return { name: name ?? "default" };
    },
  });

test("a resource's input joins each command using it as flags; create gets its values and the command's effect, the command does not", async () => {
  const seen: unknown[] = [];
  const used = tenant(seen);
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      show: defineCommand({
        description: "Show.",
        input: z.object({ id: z.string().describe("Id") }),
        uses: { tenant: used },
        run: (input, ctx) => ({ input, tenant: ctx.tenant.name }),
      }),
      add: defineCommand({
        description: "Add.",
        input: z.object({}),
        output: z.object({ tenant: z.string() }),
        effect: "write",
        uses: { tenant: used },
        plan: (input) => ({ input }),
        apply: (_changes, ctx) => ({ tenant: ctx.tenant.name }),
      }),
    },
  });
  const shown = await cli.run(["show", "--id", "a", "--tenant", "acme"]);
  expect(shown.data).toEqual({ input: { id: "a" }, tenant: "acme" });
  const dryRun = await cli.run(["add", "--tenant", "acme", "--dry-run"]);
  expect(dryRun.stderr).toContain('"command":"x add --tenant acme"');
  expect(seen).toEqual([
    { tenant: "acme", effect: "read" },
    { tenant: "acme", effect: "write" },
  ]);
  expect((await cli.run(["show", "--help"])).stdout).toMatch(
    /--tenant <string> +The tenant to act as/,
  );
  expect((await cli.run(["show", "--schema"])).data).toMatchObject({
    input: { properties: { tenant: { type: "string", description: "The tenant to act as" } } },
  });
});

test("a write job's call that checks on its job carries the resource's flags the status command takes", async () => {
  const used = tenant([]);
  const check = defineCommand({
    description: "Check a job.",
    input: z.object({ id: z.string().describe("Job id") }),
    output: z.object({ done: z.boolean(), tenant: z.string() }),
    uses: { tenant: used },
    job: { done: (status) => status.done },
    run: (input, ctx) => ({
      done: false,
      tenant: `${ctx.tenant.name}:${Object.keys(input).join()}`,
    }),
  });
  const start = defineCommand({
    description: "Start a job.",
    input: z.object({}),
    effect: "write",
    uses: { tenant: used },
    job: { resume: check },
    plan: () => ({}),
    apply: (_changes, ctx) => ctx.resume({ id: "1" }),
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { check, start } });
  const r = await cli.run(["start", "--tenant", "acme", "--wait", "0"]);
  expect(r.data).toEqual({ done: false, tenant: "acme:id" });
  expect(r.stderr).toContain('"command":"x check --id 1 --tenant acme"');
});

test("a resource's input key that a command's own input or another resource also declares is a createCli issue", () => {
  const used = tenant([]);
  const other = defineResource({
    input: z.object({ tenant: z.string().describe("Another tenant") }),
    create: () => null,
  });
  expect(() =>
    createCli({
      name: "x",
      version: "1.0.0",
      commands: {
        own: defineCommand({
          description: "Own.",
          input: z.object({ tenant: z.string().describe("Mine") }),
          uses: { tenant: used },
          run: () => null,
        }),
        both: defineCommand({
          description: "Both.",
          input: z.object({}),
          uses: { tenant: used, other },
          run: () => null,
        }),
      },
    }),
  ).toThrow(
    /own: Input field "tenant" is added by resource "tenant"; remove it from input\.[\s\S]*both: Input field "tenant" is added by both resource "tenant" and resource "other"/,
  );
});

const requiredTenant = defineResource({
  input: z.object({ tenant: z.string().optional().describe("The tenant to act as") }),
  requiredOn: { tenant: ["write", "destructive"] },
  create: (ctx) => ({ name: ctx.input.tenant ?? "none" }),
});

const tenantCli = (tenant: typeof requiredTenant) =>
  createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      show: defineCommand({
        description: "Show.",
        input: z.object({}),
        uses: { tenant },
        run: (_input, ctx) => ({ tenant: ctx.tenant.name }),
      }),
      add: defineCommand({
        description: "Add.",
        input: z.object({}),
        output: z.object({ tenant: z.string() }),
        effect: "write",
        uses: { tenant },
        plan: () => ({}),
        apply: (_changes, ctx) => ({ tenant: ctx.tenant.name }),
      }),
    },
  });

test("a requiredOn field is shown required in help and --schema on the effects it names, and optional on the others", async () => {
  const cli = tenantCli(requiredTenant);
  expect((await cli.run(["add", "--schema"])).data).toMatchObject({
    input: { required: ["tenant"] },
  });
  expect((await cli.run(["add", "--help"])).stdout).toMatch(
    /--tenant <string> +The tenant to act as \(required\)/,
  );
  expect((await cli.run(["show", "--schema"])).data).not.toHaveProperty("input.required");
  expect((await cli.run(["show", "--help"])).stdout).toMatch(
    /--tenant <string> +The tenant to act as \(optional\)/,
  );
});

test("a requiredOn field left out still reaches create, which decides the failure", async () => {
  const r = await tenantCli(requiredTenant).run(["add"]);
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual({ tenant: "none" });
});

test("a requiredOn field is shown required through a resource in between", async () => {
  const between = defineResource({
    uses: { tenant: requiredTenant },
    create: (ctx) => ctx.tenant,
  });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      add: defineCommand({
        description: "Add.",
        input: z.object({}),
        output: z.object({ tenant: z.string() }),
        effect: "write",
        uses: { between },
        plan: () => ({}),
        apply: (_changes, ctx) => ({ tenant: ctx.between.name }),
      }),
    },
  });
  expect((await cli.run(["add", "--schema"])).data).toMatchObject({
    input: { required: ["tenant"] },
  });
});

test("a requiredOn field whose schema is not optional is a createCli issue", () => {
  const strict = defineResource({
    input: z.object({ tenant: z.string().describe("The tenant to act as") }),
    requiredOn: { tenant: ["write"] },
    create: () => null,
  });
  expect(() =>
    createCli({
      name: "x",
      version: "1.0.0",
      commands: {
        show: defineCommand({
          description: "Show.",
          input: z.object({}),
          uses: { strict },
          run: () => null,
        }),
      },
    }),
  ).toThrow(
    /show: resource "strict": requiredOn field "tenant" is not optional, so the input check fails before create can; make it \.optional\(\)\./,
  );
});

test("requiredOn takes only the resource's own input fields, each with effects", () => {
  defineResource({
    input: z.object({ tenant: z.string().optional().describe("The tenant to act as") }),
    // @ts-expect-error region is not an input field
    requiredOn: { region: ["write"] },
    create: () => null,
  });
  defineResource({
    input: z.object({ tenant: z.string().optional().describe("The tenant to act as") }),
    // @ts-expect-error update is not an Effect
    requiredOn: { tenant: ["update"] },
    create: () => null,
  });
});

const adding = {
  description: "Add.",
  input: z.object({ name: z.string().optional().describe("Name") }),
  output: z.object({}),
  effect: "write",
  uses: { tenant: requiredTenant },
  plan: () => ({}),
  apply: () => ({}),
} as const;

const addWith = (examples: readonly { readonly input: { readonly tenant?: string } }[]) =>
  createCli({
    name: "x",
    version: "1.0.0",
    commands: { add: defineCommand({ ...adding, examples }) },
  });

test("an example names a resource's input field, and help and --schema print it", async () => {
  const cli = addWith([{ input: { tenant: "acme" } }]);
  expect((await cli.run(["add", "--help"])).stdout).toContain("x add --tenant acme");
  expect((await cli.run(["add", "--schema"])).data).toMatchObject({
    examples: [{ line: "x add --tenant acme" }],
  });
});

test("an example's input is checked at compile time against the command's and its resources' fields", () => {
  defineCommand({ ...adding, examples: [{ input: { name: "a", tenant: "acme" } }] });
  defineCommand({ ...adding, input: z.object({}), examples: [{ input: { tenant: "acme" } }] });
  // @ts-expect-error not a field of a command with no fields of its own, or of its resources
  defineCommand({ ...adding, input: z.object({}), examples: [{ input: { tenat: "acme" } }] });
  // @ts-expect-error not a field of the command or its resources
  defineCommand({ ...adding, examples: [{ input: { tenat: "acme" } }] });
  // @ts-expect-error a resource's field of the wrong type
  defineCommand({ ...adding, examples: [{ input: { tenant: 7 } }] });
});

test("an example that leaves out a field its command's effect requires is a createCli issue", () => {
  expect(() => addWith([{ input: { tenant: "acme" } }, { input: {} }])).toThrow(
    "add: Example 2 leaves out --tenant, which a write command requires.",
  );
});
