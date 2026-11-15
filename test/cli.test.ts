import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import { z } from "zod";
import { createCli, defineCommand } from "../src/index.js";
import { cli } from "../example/cli.js";

let env: Record<string, string>;
beforeEach(async () => {
  env = { TODO_FILE: join(await mkdtemp(join(tmpdir(), "todo-")), "todos.json") };
});
const run = (argv: string[], extra = {}) => cli.run(argv, { env, ...extra });

test("example CLI passes lint", () => {
  expect(cli.lint()).toEqual([]);
});

test("success is a one-line JSON envelope with defaults applied", async () => {
  const r = await run(["add", "Buy milk", "--tags", "home", "--tags", "food"]);
  expect(r.exitCode).toBe(0);
  expect(r.envelope).toEqual({
    ok: true,
    data: { id: 1, title: "Buy milk", priority: "medium", tags: ["home", "food"], done: false },
  });
  expect(r.stdout).not.toContain("\n");
});

test("flag forms: =value, --no-bool, globals before the command, numbers coerced", async () => {
  await run(["add", "--title=A", "--priority=high"]);
  await run(["done", "1"]);
  expect((await run(["--json", "list", "--no-all"])).envelope?.data.total).toBe(0);
  expect((await run(["list", "--all", "--limit", "1"])).envelope?.data.todos.length).toBe(1);
});

test("--input takes inline JSON, stdin and @file; flags override it", async () => {
  const r = await run(["add", "--input", '{"title":"From JSON","priority":"low"}', "--priority", "high"]);
  expect(r.envelope?.data.priority).toBe("high");
  const s = await run(["add", "--input", "-"], { stdin: '{"title":"It\'s \\"quoted\\""}' });
  expect(s.envelope?.data.title).toBe('It\'s "quoted"');
  const bad = await run(["add", "--input", '{"titel":"x"}']);
  expect(bad.envelope?.error?.code).toBe("UNKNOWN_FLAG");
});

test("--input @file names why the file could not be read", async () => {
  const dir = await mkdtemp(join(tmpdir(), "input-"));
  const missing = await run(["add", "--input", `@${join(dir, "nope.json")}`]);
  expect(missing.envelope?.error?.message).toMatch(/not found/);
  const directory = await run(["add", "--input", `@${dir}`]);
  expect(directory.exitCode).toBe(2);
  expect(directory.envelope?.error?.message).not.toMatch(/not found/);
  expect(directory.envelope?.error?.message).toMatch(/EISDIR/);
});

test("--input - without piped stdin fails fast instead of waiting", async () => {
  const r = await cli.run(["add", "--input", "-"], { env });
  expect(r.exitCode).toBe(2);
  expect(r.envelope?.error?.code).toBe("STDIN_IS_TTY");
  expect(r.envelope?.error?.hint).toMatch(/@file/);
});

test("--fields projects the result", async () => {
  await run(["add", "A"]);
  const r = await run(["list", "--fields", "todos.id,total"]);
  expect(r.envelope?.data).toEqual({ todos: [{ id: 1 }], total: 1 });
});

test("a usage error shows the command's usage line, saving a --help call", async () => {
  const r = await run(["add"]);
  expect(r.envelope?.error?.hint).toBe('Usage: todo add <title> [flags]. Run "todo add --help" for flags and examples.');
  expect((await run(["add", "x", "--priority"])).envelope?.error?.hint).toMatch(/^Usage: todo add <title> \[flags\]/);
});

test("--fields naming a path outside the output schema fails before the command runs", async () => {
  const r = await run(["add", "A", "--fields", "titel"]);
  expect(r.exitCode).toBe(2);
  expect(r.envelope?.error?.code).toBe("UNKNOWN_FIELD");
  expect(r.envelope?.error?.hint).toMatch(/title/);
  expect((await run(["list", "--fields", "todo.id"])).envelope?.error?.code).toBe("UNKNOWN_FIELD");
  expect((await run(["list", "--fields", "todos.idd"])).envelope?.error?.hint).toMatch(/todos\.id\b/);
  expect((await run(["list"])).envelope?.data.total).toBe(0);
  expect((await run(["list", "--fields", "total.x"])).envelope?.error?.code).toBe("UNKNOWN_FIELD");
});

test("--fields leaves paths under an open part of the output schema unchecked", async () => {
  const open = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      union: defineCommand({
        description: "Union.",
        input: z.object({}),
        output: z.union([z.object({ a: z.number() }), z.record(z.string(), z.number())]),
        run: () => ({ b: 1 }),
      }),
      loose: defineCommand({
        description: "Loose.",
        input: z.object({}),
        output: z.looseObject({ a: z.number() }),
        run: () => ({ a: 1, b: 2 }),
      }),
    },
  });
  expect((await open.run(["union", "--fields", "b"])).envelope?.data).toEqual({ b: 1 });
  expect((await open.run(["loose", "--fields", "b"])).envelope?.data).toEqual({ b: 2 });
});

test("invalid input names every bad flag and exits 2", async () => {
  const r = await run(["add", "--priority", "urgent"]);
  expect(r.exitCode).toBe(2);
  const error = r.envelope!.error!;
  expect(error.code).toBe("INVALID_INPUT");
  expect((error.details as any).issues.map((i: any) => i.flag)).toEqual(["--title", "--priority"]);
  expect(error.message).toMatch(/--title: required/);
  expect(error.hint!).toMatch(/todo add --help/);
});

test("typos get a suggestion", async () => {
  const flag = await run(["add", "x", "--priorty", "high"]);
  expect(flag.envelope?.error?.hint).toBe("Did you mean --priority?");
  const command = await run(["lst"]);
  expect(command.exitCode).toBe(2);
  expect(command.envelope?.error?.hint).toBe('Did you mean "list"?');
});

test("unquoted multi-word positional is rejected with a hint", async () => {
  const r = await run(["add", "Buy", "milk"]);
  expect(r.envelope?.error?.code).toBe("UNEXPECTED_ARGUMENT");
});

test("a short flag is an unknown flag, not a positional value", async () => {
  const r = await run(["add", "-y"]);
  expect(r.exitCode).toBe(2);
  expect(r.envelope?.error?.code).toBe("UNKNOWN_FLAG");
  expect(r.envelope?.error?.hint).toMatch(/--yes/);
  expect(r.envelope?.error?.hint).toMatch(/after --/);
  expect((await run(["add", "-Y"])).envelope?.error?.hint).toMatch(/--yes/);
  expect((await run(["list", "--all"])).envelope?.data.total).toBe(0);
});

test("a negative number and a dashed value after -- are still positionals", async () => {
  expect((await run(["done", "-3"])).envelope?.error?.code).toBe("NOT_FOUND");
  expect((await run(["add", "--", "-y"])).envelope?.data.title).toBe("-y");
});

test("domain errors carry code and hint; a missing todo exits 3", async () => {
  const r = await run(["done", "99"]);
  expect(r.exitCode).toBe(3);
  expect(r.envelope).toEqual({
    ok: false,
    error: {
      code: "NOT_FOUND",
      message: "No todo with id 99.",
      hint: "Run `todo list --all` to see valid ids.",
      retryable: false,
    },
  });
});

test("destructive commands need --yes", async () => {
  await run(["add", "A"]);
  const blocked = await run(["remove", "1"]);
  expect(blocked.envelope?.error?.code).toBe("CONFIRMATION_REQUIRED");
  expect((await run(["remove", "1", "--yes"])).envelope).toEqual({ ok: true, data: { removed: 1 } });
});

test("help is plain text; examples are generated from typed inputs", async () => {
  const root = await run([]);
  expect(root.exitCode).toBe(0);
  expect(root.stdout).toMatch(/remove\s+Permanently delete a todo\. \(destructive\)/);
  const add = await run(["add", "--help"]);
  expect(add.stdout).toMatch(/Usage: todo add <title> \[flags\]/);
  expect(add.stdout).toMatch(/--priority <low\|medium\|high>\s+Urgency \(default: "medium"\)/);
  expect(add.stdout).toMatch(/todo add 'File taxes' --priority high --tags money --tags q4/);
  expect((await run(["remove", "--help"])).stdout).toMatch(/todo remove 3 --yes/);
});

test("command help names --fields and points to the output contract", async () => {
  const help = (await run(["add", "--help"])).stdout;
  expect(help).toMatch(/--fields <value>\s+Comma-separated dot-paths to keep in the result/);
  expect(help).toMatch(/Run "todo --help" for the output format and exit codes\./);
  expect((await run([])).stdout).toMatch(/--fields <value>\s+.*not checked in a dry run/);
});

test("root help and --schema document the environment variables the CLI reads", async () => {
  expect((await run([])).stdout).toMatch(/Environment:\n {2}TODO_FILE {2}Path to the JSON store/);
  expect((await run(["--schema"])).envelope?.data.env).toEqual({
    TODO_FILE: "Path to the JSON store (default .todos.json)",
  });
});

test("--schema exposes JSON Schema for one command or all", async () => {
  const one = (await run(["add", "--schema"])).envelope?.data;
  expect(one.input.required).toEqual(["title"]);
  expect(one.output.properties.id.type).toBe("integer");
  const all = (await run(["--schema"])).envelope?.data;
  expect(all.commands.map((c: any) => c.command)).toEqual(["add", "list", "done", "remove"]);
});

test("TTY mode renders for humans and sends errors to stderr", async () => {
  const ok = await run(["add", "A"], { isTTY: true });
  expect(ok.stdout).toBe("Added #1: A");
  const bad = await run(["done", "9"], { isTTY: true });
  expect(bad.stdout).toBe("");
  expect(bad.stderr).toMatch(/error \[NOT_FOUND\]: No todo with id 9\.\n {2}hint:/);
});

test("nested groups, logs on stderr, object flags, output validation, lint", async () => {
  const nested = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      issue: {
        create: defineCommand({
          description: "Create an issue.",
          input: z.object({ meta: z.object({ a: z.number() }).describe("Metadata"), json: z.string().optional() }),
          positionals: ["nope" as "meta"],
          run: ({ meta }, ctx) => (ctx.log("working"), meta),
        }),
        broken: defineCommand({
          description: "",
          input: z.object({}),
          output: z.object({ id: z.number() }),
          run: () => ({ id: "1" as unknown as number }),
        }),
      },
    },
  });
  const r = await nested.run(["issue", "create", "--meta", '{"a":1}']);
  expect(r.envelope).toEqual({ ok: true, data: { a: 1 } });
  expect(r.stderr).toBe("working");
  expect((await nested.run(["issue"])).stdout).toMatch(/issue create\s+Create an issue\./);
  const broken = await nested.run(["issue", "broken"]);
  expect(broken.exitCode).toBe(1);
  expect(broken.envelope?.error?.code).toBe("OUTPUT_INVALID");
  expect(nested.lint().map((i) => `${i.command}:${i.rule}`)).toEqual([
    "issue create:field-description",
    "issue create:reserved-flag",
    "issue create:positional",
    "issue create:examples",
    "issue broken:description",
    "issue broken:examples",
  ]);
});

test("--json=true selects the envelope even when the command is unknown", async () => {
  const r = await run(["--json=true", "lsit"], { isTTY: true });
  expect(r.exitCode).toBe(2);
  expect(r.envelope?.error?.code).toBe("UNKNOWN_COMMAND");
});

test("--json=false keeps human output on a TTY", async () => {
  const r = await run(["add", "A", "--json=false"], { isTTY: true });
  expect(r.stdout).toBe("Added #1: A");
});

test("a render that throws is reported as an internal error", async () => {
  const broken = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      show: defineCommand({
        description: "Show.",
        input: z.object({}),
        run: () => ({}),
        render: () => {
          throw new Error("render bug");
        },
      }),
    },
  });
  const r = await broken.run(["show"], { isTTY: true });
  expect(r.exitCode).toBe(1);
  expect(r.stderr).toMatch(/error \[INTERNAL\]: render bug/);
});

test("--json as the value of a flag does not switch a TTY to the envelope", async () => {
  const r = await run(["add", "--title", "--json"], { isTTY: true });
  expect(r.stdout).toBe("Added #1: --json");
});

test("lint flags an optional positional before a required one, and a repeated positional", () => {
  const tagged = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      tag: defineCommand({
        description: "Tag.",
        input: z.object({
          label: z.string().optional().describe("Label"),
          id: z.string().describe("Id"),
        }),
        positionals: ["label", "id", "id"],
        examples: [{ input: { id: "a" } }],
        run: () => null,
      }),
    },
  });
  expect(tagged.lint()).toEqual([
    { command: "tag", rule: "positional", message: 'Optional positional "label" comes before required "id", so "id" cannot be passed positionally alone.' },
    { command: "tag", rule: "positional", message: 'Positional "id" is listed more than once.' },
  ]);
});

test("lint flags a field whose flag is another boolean's negation", () => {
  const clash = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      sync: defineCommand({
        description: "Sync.",
        input: z.object({
          cache: z.boolean().default(true).describe("Use the cache"),
          noCache: z.string().optional().describe("Something else"),
        }),
        examples: [{ input: {} }],
        run: () => null,
      }),
    },
  });
  expect(clash.lint()).toEqual([
    { command: "sync", rule: "reserved-flag", message: 'Input field "noCache" is spelled --no-cache, which negates "cache".' },
  ]);
});
