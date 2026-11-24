import { expect, test } from "vitest";
import { z } from "zod";

import { BUG_HINT, classify, frameworkError } from "../src/errors.ts";
import { CliError, createCli, defineCommand, type ErrorCodes } from "../src/index.ts";

const failingWith = (error: unknown, errors: ErrorCodes = {}) =>
  createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      go: defineCommand({
        description: "Fail.",
        input: z.object({}),
        errors,
        examples: [{ input: {} }],
        run: () => {
          throw error;
        },
      }),
    },
  });

const declared = (exit: ErrorCodes[string]["exit"]): ErrorCodes => ({
  FAILED: { exit, description: "It failed." },
});

test.each([
  ["failure", 1],
  ["usage", 2],
  ["notFound", 3],
  ["retryable", 4],
  ["permission", 5],
] as const)("a code declared as %s exits %i", async (exit, exitCode) => {
  const r = await failingWith(new CliError("FAILED", "No."), declared(exit)).run(["go"]);
  expect(r.exitCode).toBe(exitCode);
  expect(r.error?.retryable).toBe(exit === "retryable");
});

test("a retryable code says so in the Error Line", async () => {
  const r = await failingWith(new CliError("FAILED", "Slow down."), declared("retryable")).run([
    "go",
  ]);
  expect(r.error).toEqual({ code: "FAILED", message: "Slow down.", retryable: true });
});

const lookUp = (id: number) => {
  throw new CliError("NOT_FOUND", `No todo with id ${id}.`, {
    hint: "Run `x list` to see the ids.",
    details: { id },
  });
};

test("a CliError from a shared helper takes its Exit Class from the running command", async () => {
  const command = (errors: ErrorCodes) =>
    defineCommand({
      description: "Show one.",
      input: z.object({}),
      errors,
      examples: [{ input: {} }],
      run: () => lookUp(9),
    });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      show: command({ NOT_FOUND: { exit: "notFound", description: "No such todo." } }),
      peek: command({ NOT_FOUND: { exit: "usage", description: "Bad id." } }),
    },
  });
  const shown = await cli.run(["show"]);
  expect(shown.exitCode).toBe(3);
  expect(shown.error).toEqual({
    code: "NOT_FOUND",
    message: "No todo with id 9.",
    hint: "Run `x list` to see the ids.",
    details: { id: 9 },
    retryable: false,
  });
  expect((await cli.run(["peek"])).exitCode).toBe(2);
});

test("a code the command does not declare fails as INTERNAL naming it", async () => {
  const r = await failingWith(new CliError("RATE_LIMITED", "Slow down.")).run(["go"]);
  expect(r.exitCode).toBe(1);
  expect(r.error).toMatchObject({
    code: "INTERNAL",
    message: expect.stringContaining("RATE_LIMITED"),
    hint: expect.stringContaining("Declare RATE_LIMITED"),
    retryable: false,
  });
});

test("a thrown plain Error exits 1 as INTERNAL with its message", async () => {
  const r = await failingWith(new Error("boom")).run(["go"]);
  expect(r.exitCode).toBe(1);
  expect(r.error).toEqual({ code: "INTERNAL", message: "boom", retryable: false });
});

test("an unexpected error's stack goes to stderr, before the Error Line when piped", async () => {
  const thrower = failingWith(new Error("boom"));
  expect((await thrower.run(["go"], { isTTY: true })).stderr).toMatch(/Error: boom\n\s+at /);
  expect((await thrower.run(["go"])).stderr).toMatch(
    /Error: boom\n\s+at [\s\S]*\n\{"error":\{"code":"INTERNAL"/,
  );
});

test("an expected failure prints only its Error Line on stderr", async () => {
  const r = await failingWith(new CliError("FAILED", "No."), declared("failure")).run(["go"]);
  expect(r.stderr.split("\n")).toEqual([
    '{"error":{"code":"FAILED","message":"No.","retryable":false}}',
  ]);
});

const lastLine = (text: string): unknown => JSON.parse(text.split("\n").at(-1) ?? "");

test("a failure leaves stdout empty and ends stderr with the Error Line it returns", async () => {
  const cli = failingWith(new CliError("FAILED", "No."), declared("notFound"));
  const usage = await cli.run(["go", "--nope"]);
  const thrown = await cli.run(["go"]);
  const crash = await failingWith(new Error("boom")).run(["go"]);
  expect([usage.exitCode, thrown.exitCode, crash.exitCode]).toEqual([2, 3, 1]);
  for (const r of [usage, thrown, crash]) {
    expect(r.stdout).toBe("");
    expect(lastLine(r.stderr)).toEqual({ error: r.error });
  }
  expect(usage.error?.code).toBe("UNKNOWN_FLAG");
});

// The @ts-expect-error lines are the assertions: typecheck fails if one stops being an error.
test("ctx.fail takes only the codes the command declares", () => {
  defineCommand({
    description: "Fail.",
    input: z.object({}),
    errors: { GONE: { exit: "notFound", description: "Gone." } },
    examples: [{ input: {} }],
    run: (_input, ctx) => {
      // @ts-expect-error not declared in errors
      if (Math.random() > 2) throw ctx.fail("MISSING", "No.");
      throw ctx.fail("GONE", "No.", { hint: "Look elsewhere.", details: { id: 1 } });
    },
  });
  defineCommand({
    description: "Fail.",
    input: z.object({}),
    examples: [{ input: {} }],
    run: (_input, ctx) => {
      // @ts-expect-error a command without errors declares no code
      throw ctx.fail("GONE", "No.");
    },
  });
});

test("an error code's exit must be an Exit Class other than ok", () => {
  const failing = (errors: ErrorCodes) =>
    defineCommand({
      description: "Fail.",
      input: z.object({}),
      errors,
      examples: [{ input: {} }],
      run: () => null,
    });
  // @ts-expect-error ok is not a failure
  failing({ BAD: { exit: "ok", description: "Bad." } });
  // @ts-expect-error not an Exit Class
  failing({ BAD: { exit: "missing", description: "Bad." } });
  expect(failing({ BAD: { exit: "permission", description: "Bad." } }).errors).toBeDefined();
});

test("an author's CliError with a framework code fails as INTERNAL, hinting at a code of their own", async () => {
  const r = await failingWith(new CliError("UNKNOWN_FLAG", "Bad flag.")).run(["go"]);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("INTERNAL");
  expect(r.error?.hint).toMatch(
    /UNKNOWN_FLAG is a code the framework uses; declare a code of your own/,
  );
});

// The @ts-expect-error line is the assertion: the framework raises only codes from its own table.
test("the framework raises only codes from its table, with the table's Exit Class", () => {
  // @ts-expect-error not a framework code
  frameworkError("NOT_FOUND", "No.");
  expect(classify(frameworkError("UNKNOWN_FLAG", "No."), {}, "x").exit).toBe("usage");
});

const USAGE_HINT = 'Usage: x go [flags]. Run "x go --help" for flags and examples.';

test("a declared usage code thrown with no hint gets the command's usage line as its hint", async () => {
  const bad = (hint?: string) =>
    failingWith(new CliError("FAILED", "Bad call.", hint ? { hint } : {}), declared("usage"));
  expect((await bad().run(["go"])).error?.hint).toBe(USAGE_HINT);
  expect((await bad("Pass --x.").run(["go"])).error?.hint).toBe("Pass --x.");
  const other = failingWith(new CliError("FAILED", "No."), declared("notFound"));
  expect((await other.run(["go"])).error).not.toHaveProperty("hint");
});

test("a declared usage code thrown from render with no hint gets the command's usage line as its hint", async () => {
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      go: defineCommand({
        description: "Go.",
        input: z.object({}),
        output: z.null(),
        errors: declared("usage"),
        examples: [{ input: {} }],
        run: () => null,
        render: () => {
          throw new CliError("FAILED", "Bad call.");
        },
      }),
    },
  });
  expect((await cli.run(["go"], { isTTY: true })).stderr).toContain(`hint: ${USAGE_HINT}`);
});

const listing = defineCommand({
  description: "List todos.",
  input: z.object({
    all: z.boolean().default(false).describe("Include done ones"),
    tag: z.string().optional().describe("Only this tag"),
  }),
  examples: [{ input: {} }],
  run: () => [],
});

const pointing = (options: Parameters<typeof showRun>[0]) =>
  createCli({
    name: "x",
    version: "1.0.0",
    commands: { todo: { list: listing }, show: showRun(options) },
  });

function showRun(run: { hint?: string; tag: string }) {
  return defineCommand({
    description: "Show one.",
    input: z.object({}),
    errors: { GONE: { exit: "notFound", description: "Gone." } },
    examples: [{ input: {} }],
    run: (_input, ctx) => {
      throw ctx.fail("GONE", "No such todo.", {
        ...(run.hint ? { hint: run.hint } : {}),
        run: { command: listing, input: { all: true, tag: run.tag } },
      });
    },
  });
}

test("ctx.fail's run renders the named command's Command Line into the hint", async () => {
  expect((await pointing({ tag: "home" }).run(["show"])).error?.hint).toBe(
    "Run: x todo list --all --tag home",
  );
  expect((await pointing({ hint: "Look it up.", tag: "a b" }).run(["show"])).error?.hint).toBe(
    "Look it up. Run: x todo list --all --tag 'a b'",
  );
});

test("ctx.fail's run naming a command outside the CLI fails as OUTPUT_INVALID", async () => {
  const lone = createCli({
    name: "x",
    version: "1.0.0",
    commands: { show: showRun({ tag: "a" }) },
  });
  const r = await lone.run(["show"]);
  expect(r.exitCode).toBe(1);
  expect(r.error).toMatchObject({
    code: "OUTPUT_INVALID",
    message: expect.stringMatching(/not in this CLI/),
    hint: BUG_HINT,
  });
});

// The @ts-expect-error lines are the assertions: run's input is typed by the command it names.
test("ctx.fail's run input is typed by the named command's input", () => {
  defineCommand({
    description: "Fail.",
    input: z.object({}),
    errors: { GONE: { exit: "notFound", description: "Gone." } },
    examples: [{ input: {} }],
    run: (_input, ctx) => {
      const typo = { command: listing, input: { al: true } };
      // @ts-expect-error not a field of listing
      if (Math.random() > 2) throw ctx.fail("GONE", "No.", { run: typo });
      // @ts-expect-error a field of the wrong type
      throw ctx.fail("GONE", "No.", { run: { command: listing, input: { all: "yes" } } });
    },
  });
});

test("ctx.fail's run whose input does not survive its Command Line fails as OUTPUT_INVALID naming why", async () => {
  const moded = defineCommand({
    description: "Set a mode.",
    input: z.object({
      mode: z.enum(["fast", "slow"]).nullable().optional().describe("Mode"),
    }),
    examples: [{ input: {} }],
    run: () => null,
  });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      mode: moded,
      go: defineCommand({
        description: "Fail.",
        input: z.object({}),
        errors: { GONE: { exit: "notFound", description: "Gone." } },
        examples: [{ input: {} }],
        run: (_input, ctx) => {
          throw ctx.fail("GONE", "No.", { run: { command: moded, input: { mode: null } } });
        },
      }),
    },
  });
  const r = await cli.run(["go"]);
  expect(r.exitCode).toBe(1);
  expect(r.error).toMatchObject({
    code: "OUTPUT_INVALID",
    message: expect.stringMatching(/run.*mode/),
    hint: BUG_HINT,
  });
  expect(r.error?.message).not.toMatch(/Run: /);
});

test("ctx.fail's run whose input cannot be rendered fails as OUTPUT_INVALID", async () => {
  const filtered = defineCommand({
    description: "Filter items.",
    input: z.object({ where: z.record(z.string(), z.unknown()).optional().describe("Filter") }),
    examples: [{ input: {} }],
    run: () => null,
  });
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      filter: filtered,
      go: defineCommand({
        description: "Fail.",
        input: z.object({}),
        errors: { GONE: { exit: "notFound", description: "Gone." } },
        examples: [{ input: {} }],
        run: (_input, ctx) => {
          throw ctx.fail("GONE", "No.", { run: { command: filtered, input: { where: cyclic } } });
        },
      }),
    },
  });
  const r = await cli.run(["go"]);
  expect(r.error).toMatchObject({ code: "OUTPUT_INVALID", hint: BUG_HINT });
});
