import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand } from "../src/index.ts";

const Note = z.object({ id: z.number(), title: z.string() });

/** A CLI over an in-memory list of notes, so a test sees whether a call changed it. */
function notes() {
  const saved: z.infer<typeof Note>[] = [];
  const add = defineCommand({
    description: "Add a note.",
    input: z.object({
      title: z.string().describe("What the note says"),
      pinned: z.boolean().default(false).describe("Keep it on top"),
    }),
    output: Note,
    positionals: ["title"],
    effect: "write",
    examples: [{ input: { title: "Buy milk" } }],
    plan: ({ title }) => ({ create: { id: saved.length + 1, title } }),
    apply: ({ create }) => {
      saved.push(create);
      return create;
    },
    render: (note) => `Added #${note.id}`,
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { add } });
  return { cli, saved };
}

test("a write command's call passes plan's changes to apply and prints what apply returns", async () => {
  const { cli, saved } = notes();
  const r = await cli.run(["add", "Buy milk"]);
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual({ id: 1, title: "Buy milk" });
  expect(saved).toEqual([{ id: 1, title: "Buy milk" }]);
});

test("--dry-run prints plan's changes, ends stderr with the call to run, and changes nothing", async () => {
  const { cli, saved } = notes();
  const r = await cli.run(["add", "Buy milk", "--dry-run"]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toBe('{"create":{"id":1,"title":"Buy milk"}}');
  expect(r.stderr).toBe(`{"dryRun":{"command":"x add 'Buy milk'"}}`);
  expect(r.dryRun).toEqual({ command: "x add 'Buy milk'" });
  expect(saved).toEqual([]);
});

test("on a TTY a dry run shows the changes as JSON, says nothing changed and names the call to run", async () => {
  const { cli } = notes();
  const r = await cli.run(["add", "Buy milk", "--dry-run"], { isTTY: true });
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toBe(JSON.stringify({ create: { id: 1, title: "Buy milk" } }, null, 2));
  expect(r.stderr).toBe("dry run: nothing was changed\nrun: x add 'Buy milk'");
  expect(r.dryRun).toBeUndefined();
});

test("the dry run's command is the call without --dry-run, --fields and --json, with --input as flags, and running it applies", async () => {
  const { cli, saved } = notes();
  const dir = await mkdtemp(join(tmpdir(), "write-"));
  const file = join(dir, "input.json");
  await writeFile(file, JSON.stringify({ title: "From file", pinned: true }));
  const r = await cli.run([
    "add",
    "--input",
    `@${file}`,
    "--fields",
    "create.id",
    "--json",
    "--dry-run",
  ]);
  expect(r.stdout).toBe('{"create":{"id":1}}');
  expect(r.dryRun).toEqual({ command: "x add 'From file' --pinned" });
  const words = ["add", "From file", "--pinned"];
  expect((await cli.run(words)).data).toEqual({ id: 1, title: "From file" });
  expect(saved).toHaveLength(1);
});

test("--fields in a dry run is not checked against the output schema", async () => {
  const { cli } = notes();
  const r = await cli.run(["add", "A", "--fields", "create.title", "--dry-run"]);
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual({ create: { title: "A" } });
  expect((await cli.run(["add", "A", "--fields", "create.title"])).error?.code).toBe(
    "UNKNOWN_FIELD",
  );
});

test("a dry run whose call no shell argument can carry fails as INVALID_INPUT before plan", async () => {
  let planned = false;
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      add: defineCommand({
        description: "Add a note.",
        input: z.object({ title: z.string().describe("What the note says") }),
        output: z.null(),
        effect: "write",
        examples: [{ input: { title: "A" } }],
        plan: () => {
          planned = true;
          return {};
        },
        apply: () => null,
      }),
    },
  });
  const r = await cli.run(["add", "--input", "-", "--dry-run"], { stdin: '{"title":"a\\u0000b"}' });
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "INVALID_INPUT",
    message:
      "A dry run hands back its call as a Command Line, but this one does not survive its command line: --title holds a NUL character, which a shell argument cannot carry.",
  });
  expect(planned).toBe(false);
  expect(
    (await cli.run(["add", "--input", "-"], { stdin: '{"title":"a\\u0000b"}' })).exitCode,
  ).toBe(0);
});

const reader = createCli({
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
    notes: {
      show: defineCommand({
        description: "Show a note.",
        input: z.object({}),
        examples: [{ input: {} }],
        run: () => null,
      }),
    },
  },
});

test("--dry-run on a read command fails as DRY_RUN_UNSUPPORTED before its input is checked", async () => {
  const r = await reader.run(["show", "--dry-run"]);
  expect(r.exitCode).toBe(2);
  expect(r.error).toEqual({
    code: "DRY_RUN_UNSUPPORTED",
    message: '"x show" only reads, so it has no dry run.',
    hint: "Run it without --dry-run; it changes nothing.",
    retryable: false,
  });
});

test("--dry-run on a group is an unknown flag", async () => {
  expect((await reader.run(["notes", "--dry-run"])).error?.code).toBe("UNKNOWN_FLAG");
});

test("--dry-run takes no value, and --dry-run=false makes the call for real", async () => {
  const { cli, saved } = notes();
  const r = await cli.run(["add", "A", "--dry-run", "true"]);
  expect(r.error).toMatchObject({
    code: "UNEXPECTED_ARGUMENT",
    hint: "--dry-run takes no value: write --dry-run, or --dry-run=false.",
  });
  expect((await cli.run(["add", "A", "--dry-run=false"])).dryRun).toBeUndefined();
  expect(saved).toHaveLength(1);
});

const finishing = createCli({
  name: "x",
  version: "1.0.0",
  commands: {
    done: defineCommand({
      description: "Finish a note.",
      input: z.object({ id: z.number().describe("Note id") }),
      output: z.null(),
      positionals: ["id"],
      effect: "write",
      errors: { NOT_FOUND: { exit: "notFound", description: "No note has that id." } },
      examples: [{ input: { id: 1 } }],
      plan: ({ id }, ctx) => {
        if (id !== 1) throw ctx.fail("NOT_FOUND", `No note ${id}.`);
        return { attach: new File(["hello"], "a.txt", { type: "text/plain" }) };
      },
      apply: () => null,
    }),
  },
});

test("a dry run still fails as the real call would", async () => {
  const r = await finishing.run(["done", "9", "--dry-run"]);
  expect(r.exitCode).toBe(3);
  expect(r.error?.code).toBe("NOT_FOUND");
  expect(r.dryRun).toBeUndefined();
});

test("a dry run prints a file in its changes as its name, size and type", async () => {
  const r = await finishing.run(["done", "1", "--dry-run"]);
  expect(r.stdout).toBe('{"attach":{"name":"a.txt","size":5,"type":"text/plain"}}');
});

test("help offers --dry-run only on a write command, and --schema names the effect", async () => {
  const { cli } = notes();
  expect((await cli.run(["add", "--help"])).stdout).toMatch(
    /Also:\n(.*\n)*? {2}--dry-run +Print what would change and the call that makes it, without changing anything/,
  );
  expect((await reader.run(["show", "--help"])).stdout).not.toMatch(/--dry-run/);
  expect((await cli.run(["add", "--schema"])).data).toMatchObject({ effect: "write" });
  expect((await reader.run(["show", "--schema"])).data).toMatchObject({ effect: "read" });
});

test("root help states what a dry run writes", async () => {
  const { cli } = notes();
  expect((await cli.run([])).stdout).toMatch(
    /A --dry-run prints what would change and writes \{"dryRun":\{"command"\}\}, the call that makes the change, as the last line of stderr\./,
  );
});

const invalid = (...lines: string[]) =>
  new Error(["Invalid command definitions:", ...lines.map((line) => `  ${line}`)].join("\n"));

test("createCli reports a write command without output, or with run instead of plan and apply", () => {
  let ran = false;
  const base = { description: "x", input: z.object({}), examples: [{ input: {} }] } as const;
  // A JavaScript author, whom the types would stop, as the @ts-expect-error lines show.
  const commands = {
    // @ts-expect-error a write command declares output
    bare: defineCommand({ ...base, effect: "write", plan: () => ({}), apply: () => null }),
    runs: defineCommand({
      ...base,
      output: z.null(),
      effect: "write",
      // @ts-expect-error a write command has plan and apply, not run
      run: () => {
        ran = true;
      },
    }),
    // @ts-expect-error the effect is read, write or destructive
    wipes: defineCommand({ ...base, effect: "wipe", run: () => null }),
  };
  expect(() => createCli({ name: "x", version: "1.0.0", commands })).toThrow(
    invalid(
      "bare: A write command must declare output.",
      "runs: A write command defines plan and apply, not run.",
      'wipes: Effect "wipe" is not one of read, write, destructive.',
    ),
  );
  expect(ran).toBe(false);
});

// The @ts-expect-error lines are the assertions: typecheck fails if one stops being an error.
test("the effect decides whether a command has run or plan and apply, and plan's changes type apply", () => {
  const input = z.object({ n: z.number().describe("n") });
  const examples = [{ input: { n: 1 } }] as const;
  const output = z.number();

  // @ts-expect-error a write command does not define run
  defineCommand({ description: "x", input, output, examples, effect: "write", run: () => 1 });
  // @ts-expect-error a write command needs apply as well as plan
  defineCommand({ description: "x", input, output, examples, effect: "write", plan: () => 1 });
  // @ts-expect-error a read command has no plan
  defineCommand({ description: "x", input, examples, run: () => 1, plan: () => 1 });
  defineCommand({
    description: "x",
    input,
    output,
    examples,
    effect: "write",
    plan: () => ({ n: 1 }),
    // @ts-expect-error apply takes what plan returns
    apply: (changes: { m: string }) => changes.m.length,
  });
  defineCommand({
    description: "x",
    input,
    output,
    examples,
    effect: "write",
    plan: () => ({ n: 1 }),
    // @ts-expect-error apply returns the output's type
    apply: () => "one",
  });
  const write = defineCommand({
    description: "x",
    input,
    output,
    examples,
    effect: "write",
    errors: { GONE: { exit: "notFound", description: "Gone." } },
    plan: async ({ n }, ctx) => {
      if (n < 0) throw ctx.fail("GONE", "gone");
      // @ts-expect-error plan's ctx.fail takes only declared codes
      if (n > 9) throw ctx.fail("OTHER", "other");
      return { twice: n * 2 };
    },
    apply: ({ twice }, ctx) => {
      if (twice < 0) throw ctx.fail("GONE", "gone");
      return twice;
    },
  });
  expect(write.effect).toBe("write");
});

const posting = (input: z.ZodObject) =>
  createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      post: defineCommand({
        description: "Post.",
        input,
        output: z.null(),
        effect: "write",
        examples: [{ input: {} }],
        plan: () => ({}),
        apply: () => null,
      }),
    },
  });

test("a dry run whose input holds a lone surrogate fails as INVALID_INPUT", async () => {
  const cli = posting(z.object({ title: z.string().optional().describe("Title") }));
  const r = await cli.run(["post", "--input", "-", "--dry-run"], { stdin: '{"title":"a\\ud800"}' });
  expect(r.error).toMatchObject({
    code: "INVALID_INPUT",
    message: expect.stringMatching(
      /--title holds a lone surrogate, which a shell argument cannot carry/,
    ),
  });
});

test("a NUL inside an object field is JSON-escaped in its word, so the dry run hands back the call", async () => {
  const cli = posting(
    z.object({ body: z.object({ text: z.string() }).optional().describe("Body") }),
  );
  const r = await cli.run(["post", "--input", "-", "--dry-run"], {
    stdin: '{"body":{"text":"a\\u0000b"}}',
  });
  expect(r.exitCode).toBe(0);
  expect(r.dryRun).toEqual({ command: `x post --body '{"text":"a\\u0000b"}'` });
});

test("apply may not declare a narrower parameter than plan returns", () => {
  defineCommand({
    description: "x",
    input: z.object({}),
    output: z.number(),
    examples: [{ input: {} }],
    effect: "write",
    plan: () => ({ n: 1 }),
    // @ts-expect-error plan's changes have no missing field
    apply: (changes: { n: number; missing: string }) => changes.missing.length,
  });
});
