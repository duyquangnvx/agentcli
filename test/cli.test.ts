import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { z } from "zod";
import { createCli, defineCommand } from "../src/index.js";
import { cli } from "../example/todo.js";

let env: Record<string, string>;
beforeEach(async () => {
  env = { TODO_FILE: join(await mkdtemp(join(tmpdir(), "todo-")), "todos.json") };
});
const run = (argv: string[], extra = {}) => cli.run(argv, { env, ...extra });

test("example CLI passes lint", () => {
  assert.deepEqual(cli.lint(), []);
});

test("success is a one-line JSON envelope with defaults applied", async () => {
  const r = await run(["add", "Buy milk", "--tags", "home", "--tags", "food"]);
  assert.equal(r.exitCode, 0);
  assert.deepEqual(r.envelope, {
    ok: true,
    data: { id: 1, title: "Buy milk", priority: "medium", tags: ["home", "food"], done: false },
  });
  assert.ok(!r.stdout.includes("\n"));
});

test("flag forms: =value, --no-bool, globals before the command, numbers coerced", async () => {
  await run(["add", "--title=A", "--priority=high"]);
  await run(["done", "1"]);
  assert.equal((await run(["--json", "list", "--no-all"])).envelope?.data.total, 0);
  assert.equal((await run(["list", "--all", "--limit", "1"])).envelope?.data.todos.length, 1);
});

test("--input takes inline JSON, stdin and @file; flags override it", async () => {
  const r = await run(["add", "--input", '{"title":"From JSON","priority":"low"}', "--priority", "high"]);
  assert.equal(r.envelope?.data.priority, "high");
  const s = await run(["add", "--input", "-"], { stdin: '{"title":"It\'s \\"quoted\\""}' });
  assert.equal(s.envelope?.data.title, 'It\'s "quoted"');
  const bad = await run(["add", "--input", '{"titel":"x"}']);
  assert.equal(bad.envelope?.error?.code, "UNKNOWN_FLAG");
});

test("--fields projects the result", async () => {
  await run(["add", "A"]);
  const r = await run(["list", "--fields", "todos.id,total"]);
  assert.deepEqual(r.envelope?.data, { todos: [{ id: 1 }], total: 1 });
});

test("invalid input names every bad flag and exits 2", async () => {
  const r = await run(["add", "--priority", "urgent"]);
  assert.equal(r.exitCode, 2);
  const error = r.envelope!.error!;
  assert.equal(error.code, "INVALID_INPUT");
  assert.deepEqual((error.details as any).issues.map((i: any) => i.flag), ["--title", "--priority"]);
  assert.match(error.message, /--title: required/);
  assert.match(error.hint!, /todo add --help/);
});

test("typos get a suggestion", async () => {
  const flag = await run(["add", "x", "--priorty", "high"]);
  assert.equal(flag.envelope?.error?.hint, "Did you mean --priority?");
  const command = await run(["lst"]);
  assert.equal(command.exitCode, 2);
  assert.equal(command.envelope?.error?.hint, 'Did you mean "list"?');
});

test("unquoted multi-word positional is rejected with a hint", async () => {
  const r = await run(["add", "Buy", "milk"]);
  assert.equal(r.envelope?.error?.code, "UNEXPECTED_ARGUMENT");
});

test("domain errors carry code and hint, exit 1", async () => {
  const r = await run(["done", "99"]);
  assert.equal(r.exitCode, 1);
  assert.deepEqual(r.envelope, {
    ok: false,
    error: { code: "NOT_FOUND", message: "No todo with id 99.", hint: "Run `todo list --all` to see valid ids." },
  });
});

test("destructive commands need --yes", async () => {
  await run(["add", "A"]);
  const blocked = await run(["remove", "1"]);
  assert.equal(blocked.envelope?.error?.code, "CONFIRMATION_REQUIRED");
  assert.deepEqual((await run(["remove", "1", "--yes"])).envelope, { ok: true, data: { removed: 1 } });
});

test("help is plain text; examples are generated from typed inputs", async () => {
  const root = await run([]);
  assert.equal(root.exitCode, 0);
  assert.match(root.stdout, /remove\s+Permanently delete a todo\. \(destructive\)/);
  const add = await run(["add", "--help"]);
  assert.match(add.stdout, /Usage: todo add <title> \[flags\]/);
  assert.match(add.stdout, /--priority <low\|medium\|high>\s+Urgency \(default: "medium"\)/);
  assert.match(add.stdout, /todo add 'File taxes' --priority high --tags money --tags q4/);
  assert.match((await run(["remove", "--help"])).stdout, /todo remove 3 --yes/);
});

test("--schema exposes JSON Schema for one command or all", async () => {
  const one = (await run(["add", "--schema"])).envelope?.data;
  assert.deepEqual(one.input.required, ["title"]);
  assert.equal(one.output.properties.id.type, "integer");
  const all = (await run(["--schema"])).envelope?.data;
  assert.deepEqual(all.commands.map((c: any) => c.command), ["add", "list", "done", "remove"]);
});

test("TTY mode renders for humans and sends errors to stderr", async () => {
  const ok = await run(["add", "A"], { isTTY: true });
  assert.equal(ok.stdout, "Added #1: A");
  const bad = await run(["done", "9"], { isTTY: true });
  assert.equal(bad.stdout, "");
  assert.match(bad.stderr, /error \[NOT_FOUND\]: No todo with id 9\.\n {2}hint:/);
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
  assert.deepEqual(r.envelope, { ok: true, data: { a: 1 } });
  assert.equal(r.stderr, "working");
  assert.match((await nested.run(["issue"])).stdout, /issue create\s+Create an issue\./);
  const broken = await nested.run(["issue", "broken"]);
  assert.equal(broken.exitCode, 1);
  assert.equal(broken.envelope?.error?.code, "OUTPUT_INVALID");
  assert.deepEqual(
    nested.lint().map((i) => `${i.command}:${i.rule}`),
    [
      "issue create:field-description",
      "issue create:reserved-flag",
      "issue create:positional",
      "issue create:examples",
      "issue broken:description",
      "issue broken:examples",
    ],
  );
});
