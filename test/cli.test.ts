import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import { z } from "zod";
import { createCli, defineCommand } from "../src/index.js";
import { cli } from "../example/todo.js";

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
