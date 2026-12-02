import { expect, test } from "vitest";
import { z } from "zod";

import {
  type ChangeEffect,
  createCli,
  defineCommand,
  type ErrorCodes,
  type WriteDef,
} from "../src/index.ts";

/** A CLI over an in-memory list of note ids, so a test sees whether a call removed one. */
function notes() {
  const saved = [1, 2, 3];
  const remove = defineCommand({
    description: "Remove a note.",
    input: z.object({ id: z.number().int().describe("Note id") }),
    output: z.object({ removed: z.number() }),
    positionals: ["id"],
    effect: "destructive",
    target: "id",
    examples: [{ input: { id: 3 } }],
    plan: ({ id }) => ({ remove: id }),
    apply: ({ remove }) => {
      saved.splice(saved.indexOf(remove), 1);
      return { removed: remove };
    },
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { remove } });
  return { cli, saved, remove };
}

test("a destructive command runs when --confirm repeats its Target", async () => {
  const { cli, saved } = notes();
  const r = await cli.run(["remove", "3", "--confirm", "3"]);
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual({ removed: 3 });
  expect(saved).toEqual([1, 2]);
});

test("--confirm of a scalar Target given twice fails as REPEATED_FLAG, and nothing is removed", async () => {
  const { cli, saved } = notes();
  const r = await cli.run(["remove", "3", "--confirm", "2", "--confirm", "3"]);
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "REPEATED_FLAG",
    message: '--confirm is given more than once for "x remove".',
  });
  expect(saved).toEqual([1, 2, 3]);
});

test("--confirm 03 does not confirm 3, since an integer is written in decimal digits", async () => {
  const { cli, saved } = notes();
  const r = await cli.run(["remove", "3", "--confirm", "03"]);
  expect(r.error).toMatchObject({
    code: "CONFIRMATION_MISMATCH",
    details: { target: "id", value: 3, confirm: "03" },
  });
  expect(saved).toEqual([1, 2, 3]);
});

test("without --confirm a destructive command fails as CONFIRMATION_REQUIRED before its input is checked", async () => {
  const { cli, saved } = notes();
  const r = await cli.run(["remove", "nope"]);
  expect(r.exitCode).toBe(2);
  expect(r.error).toEqual({
    code: "CONFIRMATION_REQUIRED",
    message: '"x remove" deletes or irreversibly changes state, so it needs --confirm <id>.',
    hint: "Run it with --dry-run to see what would change and get the call that makes it, or repeat the id it changes as --confirm <id>.",
    retryable: false,
  });
  expect(saved).toEqual([1, 2, 3]);
});

test("a --confirm that differs from the Target fails as CONFIRMATION_MISMATCH, naming both", async () => {
  const { cli, saved } = notes();
  const r = await cli.run(["remove", "3", "--confirm", "2"]);
  expect(r.exitCode).toBe(2);
  expect(r.error).toEqual({
    code: "CONFIRMATION_MISMATCH",
    message: "--confirm 2 does not match the Target, --id 3.",
    hint: "Check which id you mean, then repeat it as --confirm.",
    details: { target: "id", value: 3, confirm: 2 },
    retryable: false,
  });
  expect(saved).toEqual([1, 2, 3]);
});

test("a --confirm the Target's schema rejects fails as CONFIRMATION_MISMATCH, not INVALID_INPUT", async () => {
  const { cli } = notes();
  const r = await cli.run(["remove", "3", "--confirm", "three"]);
  expect(r.error).toMatchObject({
    code: "CONFIRMATION_MISMATCH",
    message: '--confirm "three" does not match the Target, --id 3.',
    details: { target: "id", value: 3, confirm: "three" },
  });
});

test("invalid input fails as INVALID_INPUT before --confirm is compared", async () => {
  const { cli } = notes();
  expect((await cli.run(["remove", "x", "--confirm", "3"])).error?.code).toBe("INVALID_INPUT");
});

test("a dry run needs no --confirm, changes nothing, and hands back the call with --confirm naming the Target", async () => {
  const { cli, saved } = notes();
  const r = await cli.run(["remove", "3", "--dry-run"]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toBe('{"remove":3}');
  expect(r.stderr).toBe('{"dryRun":{"command":"x remove 3 --confirm 3"}}');
  expect(r.dryRun).toEqual({ command: "x remove 3 --confirm 3" });
  expect(saved).toEqual([1, 2, 3]);
  expect((await cli.run(["remove", "3", "--confirm", "3"])).exitCode).toBe(0);
});

test("a dry run checks a --confirm it is given, and hands it back once", async () => {
  const { cli } = notes();
  expect((await cli.run(["remove", "3", "--confirm", "2", "--dry-run"])).error?.code).toBe(
    "CONFIRMATION_MISMATCH",
  );
  expect((await cli.run(["remove", "3", "--confirm", "3", "--dry-run"])).dryRun).toEqual({
    command: "x remove 3 --confirm 3",
  });
});

test("--confirm is compared before the environment is read", async () => {
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      drop: defineCommand({
        description: "Drop a table.",
        input: z.object({ table: z.string().describe("Table name") }),
        output: z.null(),
        positionals: ["table"],
        env: z.object({ DB_URL: z.string().describe("Database URL") }),
        effect: "destructive",
        target: "table",
        examples: [{ input: { table: "users" } }],
        plan: ({ table }) => ({ table }),
        apply: () => null,
      }),
    },
  });
  expect((await cli.run(["drop", "users"])).error?.code).toBe("CONFIRMATION_REQUIRED");
  expect((await cli.run(["drop", "users", "--confirm", "user"])).error?.code).toBe(
    "CONFIRMATION_MISMATCH",
  );
  expect((await cli.run(["drop", "users", "--confirm", "users"])).error?.code).toBe("MISSING_ENV");
});

test("--yes, --force and -f on a destructive command hint --confirm", async () => {
  const { cli } = notes();
  for (const flag of ["--yes", "--force", "-f"]) {
    expect((await cli.run(["remove", "3", flag])).error).toMatchObject({
      code: "UNKNOWN_FLAG",
      hint: expect.stringMatching(/^Did you mean --confirm\?/),
    });
  }
});

test("--confirm on a read or write command is an unknown flag", async () => {
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      show: defineCommand({
        description: "Show a note.",
        input: z.object({ id: z.number().describe("Note id") }),
        positionals: ["id"],
        examples: [{ input: { id: 1 } }],
        run: ({ id }) => ({ id }),
      }),
      rename: defineCommand({
        description: "Rename a note.",
        input: z.object({ id: z.number().describe("Note id") }),
        output: z.null(),
        positionals: ["id"],
        effect: "write",
        target: "id",
        examples: [{ input: { id: 1 } }],
        plan: () => ({}),
        apply: () => null,
      }),
    },
  });
  expect((await cli.run(["show", "1", "--confirm", "1"])).error?.code).toBe("UNKNOWN_FLAG");
  expect((await cli.run(["rename", "1", "--confirm", "1"])).error?.code).toBe("UNKNOWN_FLAG");
  expect((await cli.run(["rename", "1", "--dry-run"])).dryRun).toEqual({ command: "x rename 1" });
});

function bulk() {
  const removed: number[][] = [];
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      remove: defineCommand({
        description: "Remove notes.",
        input: z.object({ ids: z.array(z.number()).min(1).describe("Note ids") }),
        output: z.array(z.number()),
        positionals: ["ids"],
        effect: "destructive",
        target: "ids",
        examples: [{ input: { ids: [3, 4] } }],
        plan: ({ ids }) => ids,
        apply: (ids) => {
          removed.push(ids);
          return ids;
        },
      }),
    },
  });
  return { cli, removed };
}

test("an array Target is confirmed with commas, in the same order", async () => {
  const { cli, removed } = bulk();
  expect((await cli.run(["remove", "5", "4", "--confirm", "4,5"])).error?.code).toBe(
    "CONFIRMATION_MISMATCH",
  );
  expect((await cli.run(["remove", "3", "4", "5", "--confirm", "3,4,5"])).data).toEqual([3, 4, 5]);
  expect(removed).toEqual([[3, 4, 5]]);
});

test("a dry run of an array Target hands back a call that confirms it", async () => {
  const { cli, removed } = bulk();
  const { dryRun } = await cli.run(["remove", "3", "4", "--dry-run"]);
  expect(dryRun).toEqual({ command: "x remove 3 4 --confirm 3 --confirm 4" });
  expect((await cli.run(["remove", "3", "4", "--confirm", "3", "--confirm", "4"])).exitCode).toBe(
    0,
  );
  expect(removed).toEqual([[3, 4]]);
});

test("a word after --confirm of an array Target fails, and nothing is removed", async () => {
  const { cli, removed } = bulk();
  const r = await cli.run(["remove", "--confirm", "3", "3"]);
  expect(r.error).toMatchObject({
    code: "UNEXPECTED_ARGUMENT",
    hint: expect.stringMatching(/^--confirm takes several values: repeat it/),
  });
  expect(removed).toEqual([]);
});

test("help names --confirm of an array Target without dots, with the forms that take several values", async () => {
  const help = (await bulk().cli.run(["remove", "--help"])).stdout;
  expect(help).toMatch(/^Usage: x remove <ids\.\.\.> \[flags\]$/m);
  expect(help).toMatch(
    /^ {2}--confirm <ids> +The Target repeated.*\(required without --dry-run\); takes several values: repeat it \(--confirm a --confirm b\)/m,
  );
});

test("a Target from --input is still restated in --confirm, and comes back as flags in the dry run", async () => {
  const { cli } = notes();
  expect((await cli.run(["remove", "--input", "-"], { stdin: '{"id":3}' })).error?.code).toBe(
    "CONFIRMATION_REQUIRED",
  );
  expect(
    (await cli.run(["remove", "--input", "-", "--dry-run"], { stdin: '{"id":3}' })).dryRun,
  ).toEqual({ command: "x remove 3 --confirm 3" });
  expect(
    (await cli.run(["remove", "--input", "-", "--confirm", "3"], { stdin: '{"id":3}' })).data,
  ).toEqual({ removed: 3 });
});

test("without --confirm, --input - is not read: stdin that is not JSON still fails as CONFIRMATION_REQUIRED", async () => {
  const { cli, saved } = notes();
  const { error } = await cli.run(["remove", "--input", "-"], { stdin: "not json" });
  expect(error?.code).toBe("CONFIRMATION_REQUIRED");
  expect(saved).toEqual([1, 2, 3]);
});

test("ctx.commandLine naming a destructive command hands back its dry run, never a confirmed call", async () => {
  const { remove } = notes();
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      remove,
      archive: defineCommand({
        description: "Archive a note.",
        input: z.object({ id: z.number().int().describe("Note id") }),
        positionals: ["id"],
        errors: { TOO_BIG: { exit: "failure", description: "Too big to archive." } },
        examples: [{ input: { id: 3 } }],
        run: ({ id }, ctx) => {
          throw ctx.fail("TOO_BIG", "Too big.", {
            hint: `Run: ${ctx.commandLine(remove, { id })}`,
          });
        },
      }),
    },
  });
  expect((await cli.run(["archive", "3"])).error?.hint).toBe("Run: x remove 3 --dry-run");
});

test("help marks a destructive command, names its --confirm, and shows its examples as dry runs", async () => {
  const { cli } = notes();
  expect((await cli.run([])).stdout).toMatch(/^ {2}remove +Remove a note\. \(destructive\)$/m);
  const help = (await cli.run(["remove", "--help"])).stdout;
  expect(help).toMatch(/^Remove a note\.\nDestructive: requires --confirm <id>\.$/m);
  expect(help).toMatch(
    /^ {2}--confirm <id> +The Target repeated, to run the command; a dry run hands back the call with it \(required without --dry-run\)$/m,
  );
  expect(help).toMatch(/Examples:\n {2}x remove 3 --dry-run\n/);
  expect(help).not.toMatch(/--confirm 3/);
});

test("--schema names the effect and the Target, and keeps examples as authored", async () => {
  const { cli } = notes();
  const r = await cli.run(["remove", "--schema"]);
  expect(r.data).toMatchObject({
    effect: "destructive",
    target: "id",
    examples: [{ line: "x remove 3", argv: ["remove", "3"] }],
  });
});

const invalid = (...lines: string[]) =>
  new Error(["Invalid command definitions:", ...lines.map((line) => `  ${line}`)].join("\n"));

test("createCli reports a Target that a caller could not restate on every call", () => {
  const changes = {
    description: "x",
    output: z.null(),
    effect: "destructive",
    examples: [{ input: {} }],
    plan: () => ({}),
    apply: () => null,
  } as const;
  const field = (schema: z.ZodType) => z.object({ t: schema.describe("t") });
  // A JavaScript author, whom the types would stop: the definitions go through as untyped.
  const untyped = (definition: object) => defineCommand(definition as never);
  const commands = {
    none: untyped({ ...changes, input: z.object({}) }),
    missing: untyped({ ...changes, input: z.object({}), target: "gone" }),
    optional: untyped({ ...changes, input: field(z.string().optional()), target: "t" }),
    defaulted: untyped({ ...changes, input: field(z.string().default("a")), target: "t" }),
    caught: untyped({ ...changes, input: field(z.string().catch("a")), target: "t" }),
    prefaulted: untyped({ ...changes, input: field(z.string().prefault("a")), target: "t" }),
    nullable: untyped({ ...changes, input: field(z.string().nullable()), target: "t" }),
    object: untyped({ ...changes, input: field(z.object({ a: z.string() })), target: "t" }),
    json: untyped({ ...changes, input: field(z.unknown()), target: "t" }),
    record: untyped({ ...changes, input: field(z.record(z.string(), z.string())), target: "t" }),
    confirms: untyped({
      ...changes,
      input: z.object({ t: z.string().describe("t"), confirm: z.string().describe("c") }),
      target: "t",
    }),
    reads: untyped({
      description: "x",
      input: field(z.string()),
      target: "t",
      examples: [{ input: { t: "a" } }],
      run: () => null,
    }),
  };
  expect(() => createCli({ name: "x", version: "1.0.0", commands })).toThrow(
    invalid(
      "none: A destructive command must declare target, the input field naming what it changes.",
      'missing: Target "gone" is not an input field.',
      'optional: Target "t" is optional or has a default; the caller must name it on every call.',
      'defaulted: Target "t" is optional or has a default; the caller must name it on every call.',
      'caught: Target "t" is optional or has a default; the caller must name it on every call.',
      'prefaulted: Target "t" is optional or has a default; the caller must name it on every call.',
      'nullable: Target "t" is nullable; a Target names something.',
      'object: Target "t" is an object or JSON field, which --confirm cannot repeat.',
      'json: Target "t" is an object or JSON field, which --confirm cannot repeat.',
      'record: Target "t" is an object or JSON field, which --confirm cannot repeat.',
      'confirms: Input field "confirm" is added by destructive; remove it from input.',
      "reads: A read command has no target; it changes nothing.",
    ),
  );
});

// The @ts-expect-error lines are the assertions: typecheck fails if one stops being an error.
test("target is a required, non-null input field: required on destructive, optional on write, absent on read", () => {
  const input = z.object({
    id: z.number().describe("id"),
    note: z.string().optional().describe("note"),
    tag: z.string().nullable().describe("tag"),
  });
  const examples = [{ input: { id: 1, tag: null } }] as const;
  const changes = {
    description: "x",
    input,
    output: z.null(),
    examples,
    plan: () => ({}),
    apply: () => null,
  } as const;

  defineCommand({ ...changes, effect: "destructive", target: "id" });
  // @ts-expect-error a destructive command declares its target
  defineCommand({ ...changes, effect: "destructive" });
  // @ts-expect-error the target is an input field
  defineCommand({ ...changes, effect: "destructive", target: "gone" });
  // @ts-expect-error the target is required on every call
  defineCommand({ ...changes, effect: "destructive", target: "note" });
  // @ts-expect-error the target is not nullable
  defineCommand({ ...changes, effect: "destructive", target: "tag" });
  defineCommand({ ...changes, effect: "write" });
  defineCommand({ ...changes, effect: "write", target: "id" });
  // @ts-expect-error a write command's target is an input field too
  defineCommand({ ...changes, effect: "write", target: "gone" });
  // @ts-expect-error a read command has no target
  defineCommand({ description: "x", input, examples, target: "id", run: () => null });
  defineCommand({
    description: "x",
    input,
    output: z.array(z.number()),
    list: { limit: 5 },
    examples,
    // @ts-expect-error a List Command has no target
    target: "id",
    run: () => [],
  });
  const remove = defineCommand({ ...changes, effect: "destructive", target: "id" });
  expect(remove.target).toBe("id");
});

test("a destructive command's examples take no confirm", () => {
  defineCommand({
    description: "x",
    input: z.object({ id: z.number().describe("id") }),
    output: z.null(),
    effect: "destructive",
    target: "id",
    // @ts-expect-error --confirm never appears in an example
    examples: [{ input: { id: 1, confirm: 1 } }],
    plan: () => ({}),
    apply: () => null,
  });
});

test("a read or write command may have an input field of its own named confirm", async () => {
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      echo: defineCommand({
        description: "Echo.",
        input: z.object({ confirm: z.string().describe("Text") }),
        examples: [{ input: { confirm: "a" } }],
        run: ({ confirm }) => confirm,
      }),
    },
  });
  expect((await cli.run(["echo", "--confirm", "a"])).data).toBe("a");
});

test("createCli rejects a positional naming a field the framework adds", () => {
  // A JavaScript author, whom the types would stop: the definitions go through as untyped.
  const untyped = (definition: object) => defineCommand(definition as never);
  const commands = {
    remove: untyped({
      description: "x",
      input: z.object({ id: z.number().describe("id") }),
      output: z.null(),
      positionals: ["id", "confirm"],
      effect: "destructive",
      target: "id",
      examples: [{ input: { id: 1 } }],
      plan: () => ({}),
      apply: () => null,
    }),
    list: untyped({
      description: "x",
      input: z.object({}),
      output: z.array(z.number()),
      positionals: ["limit"],
      list: { limit: 5 },
      examples: [{ input: {} }],
      run: () => [],
    }),
  };
  expect(() => createCli({ name: "x", version: "1.0.0", commands })).toThrow(
    invalid(
      'remove: Positional "confirm" is not an input field.',
      'list: Positional "limit" is not an input field.',
    ),
  );
});

test("--confirm in --input is refused: it is a flag only", async () => {
  const { cli, saved } = notes();
  const r = await cli.run(["remove", "--input", "-", "--confirm", "3"], {
    stdin: '{"id":3,"confirm":"junk"}',
  });
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "UNKNOWN_FLAG",
    message: "--input cannot set confirm; pass --confirm on the command line.",
  });
  expect(saved).toEqual([1, 2, 3]);
});

test("an effect widened to write or destructive cannot skip the target", () => {
  const input = z.object({ id: z.number().describe("id") });
  const output = z.null();
  const effect: ChangeEffect = Math.random() < 0.5 ? "write" : "destructive";
  // @ts-expect-error a value that may be destructive needs its target
  const typed: WriteDef<typeof input, typeof output, ErrorCodes, z.ZodObject, object> = {
    description: "x",
    input,
    output,
    effect: "destructive",
    examples: [{ input: { id: 1 } }],
    plan: () => ({}),
    apply: () => null,
  };
  // @ts-expect-error an effect that may be destructive needs its target
  defineCommand({
    description: "x",
    input,
    output,
    effect,
    examples: [{ input: { id: 1 } }],
    plan: () => ({}),
    apply: () => null,
  });
  defineCommand({
    description: "x",
    input,
    output,
    effect,
    target: "id",
    examples: [{ input: { id: 1 } }],
    plan: () => ({}),
    apply: () => null,
  });
  expect(typed.effect).toBe("destructive");
});

/** A destructive command whose Target is a boolean, recording what it was told to set. */
function switches() {
  const set: boolean[] = [];
  const toggle = defineCommand({
    description: "Turn publishing on or off.",
    input: z.object({ enabled: z.boolean().describe("Publish or not") }),
    output: z.object({ enabled: z.boolean() }),
    effect: "destructive",
    target: "enabled",
    examples: [{ input: { enabled: false } }],
    plan: ({ enabled }) => ({ enabled }),
    apply: ({ enabled }) => {
      set.push(enabled);
      return { enabled };
    },
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { toggle } });
  return { cli, set };
}

test("--confirm takes a value for a boolean Target, true or false", async () => {
  const { cli, set } = switches();
  expect((await cli.run(["toggle", "--enabled", "--confirm", "true"])).exitCode).toBe(0);
  expect((await cli.run(["toggle", "--no-enabled", "--confirm", "false"])).exitCode).toBe(0);
  expect(set).toEqual([true, false]);
});

test("--confirm is never a switch nor negated, whatever the Target's type", async () => {
  const { cli, set } = switches();
  const bare = await cli.run(["toggle", "--enabled", "--confirm"]);
  const negatedConfirm = await cli.run(["toggle", "--no-enabled", "--no-confirm"]);
  expect([bare.exitCode, bare.error?.code]).toEqual([2, "MISSING_VALUE"]);
  expect([negatedConfirm.exitCode, negatedConfirm.error?.code]).toEqual([2, "UNKNOWN_FLAG"]);
  expect(set).toEqual([]);
});

test("a dry run of a boolean Target hands back --confirm with its value", async () => {
  const { cli } = switches();
  const r = await cli.run(["toggle", "--no-enabled", "--dry-run"]);
  expect(r.dryRun).toEqual({ command: "x toggle --no-enabled --confirm false" });
  const help = (await cli.run(["toggle", "--help"])).stdout;
  expect(help).toContain("Destructive: requires --confirm <enabled>.");
});
