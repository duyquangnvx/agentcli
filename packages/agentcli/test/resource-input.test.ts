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
