import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { cli } from "../example/cli.ts";
import { CliError, createCli, defineCommand } from "../src/index.ts";

let env: Record<string, string>;
beforeEach(async () => {
  env = {
    TODO_FILE: join(await mkdtemp(join(tmpdir(), "todo-")), "todos.json"),
  };
});
const run = (argv: string[], extra = {}) => cli.run(argv, { env, ...extra });

test("success prints the data alone as one JSON line on stdout, defaults applied", async () => {
  const r = await run(["add", "Buy milk", "--tags", "home", "--tags", "food"]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toBe(
    '{"id":1,"title":"Buy milk","priority":"medium","tags":["home","food"],"done":false}',
  );
  expect(r.stderr).toBe("");
});

test("an array, a scalar and no value each print as one JSON value", async () => {
  const command = (value: unknown) =>
    defineCommand({
      description: "Return a value.",
      input: z.object({}),
      examples: [{ input: {} }],
      run: () => value,
    });
  const values = createCli({
    name: "x",
    version: "1.0.0",
    commands: { list: command([1, 2]), count: command(3), none: command(undefined) },
  });
  expect((await values.run(["list"])).stdout).toBe("[1,2]");
  expect((await values.run(["count"])).stdout).toBe("3");
  const none = await values.run(["none"]);
  expect(none.stdout).toBe("null");
  expect(none.data).toBeNull();
});

test("a value JSON cannot represent prints null", async () => {
  const unrepresentable = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      get: defineCommand({
        description: "Return a value that serializes to nothing.",
        input: z.object({}),
        examples: [{ input: {} }],
        run: () => ({ toJSON: () => undefined }),
      }),
    },
  });
  const r = await unrepresentable.run(["get"]);
  expect(r.stdout).toBe("null");
  expect(r.data).toBeNull();
});

test("a log written after the call has ended never follows the Error Line", async () => {
  const LATE_LOG_MS = 10;
  const late = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      race: defineCommand({
        description: "Fail while another task is still running.",
        input: z.object({}),
        examples: [{ input: {} }],
        async run(_input, ctx) {
          await Promise.all([
            new Promise<void>((resolve) =>
              setTimeout(() => {
                ctx.log("request finished");
                resolve();
              }, LATE_LOG_MS),
            ),
            Promise.reject(new CliError("FAILED", "One task failed.")),
          ]);
        },
      }),
    },
  });
  const lines: string[] = [];
  const write = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    lines.push(String(chunk).trimEnd());
    return true;
  });
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  try {
    await late.main(["race"]);
    await new Promise((resolve) => setTimeout(resolve, LATE_LOG_MS * 3));
  } finally {
    write.mockRestore();
    stdout.mockRestore();
    process.exitCode = 0;
  }
  expect(lines.at(-1)).toMatch(/^\{"error":\{"code":"FAILED"/);
});

test("flag forms: =value, --no-bool, globals before the command, numbers coerced", async () => {
  await run(["add", "--title=A", "--priority=high"]);
  await run(["done", "1"]);
  expect((await run(["--json", "list", "--no-all"])).data.length).toBe(0);
  expect((await run(["list", "--all", "--limit", "1"])).data.length).toBe(1);
});

test("--input takes inline JSON, stdin and @file; flags override it", async () => {
  const r = await run([
    "add",
    "--input",
    '{"title":"From JSON","priority":"low"}',
    "--priority",
    "high",
  ]);
  expect(r.data.priority).toBe("high");
  const s = await run(["add", "--input", "-"], {
    stdin: '{"title":"It\'s \\"quoted\\""}',
  });
  expect(s.data.title).toBe('It\'s "quoted"');
  const bad = await run(["add", "--input", '{"titel":"x"}']);
  expect(bad.error?.code).toBe("UNKNOWN_FLAG");
});

test("--input @file names why the file could not be read", async () => {
  const dir = await mkdtemp(join(tmpdir(), "input-"));
  const missing = await run(["add", "--input", `@${join(dir, "nope.json")}`]);
  expect(missing.error?.message).toMatch(/not found/);
  const directory = await run(["add", "--input", `@${dir}`]);
  expect(directory.exitCode).toBe(2);
  expect(directory.error?.message).not.toMatch(/not found/);
  expect(directory.error?.message).toMatch(/EISDIR/);
});

test("--input - without piped stdin fails fast instead of waiting", async () => {
  const r = await cli.run(["add", "--input", "-"], { env });
  expect(r.exitCode).toBe(2);
  expect(r.error?.code).toBe("STDIN_IS_TTY");
  expect(r.error?.hint).toMatch(/@file/);
});

test("--fields projects the result", async () => {
  await run(["add", "A"]);
  const r = await run(["list", "--fields", "id,title"]);
  expect(r.data).toEqual([{ id: 1, title: "A" }]);
});

test("a usage error shows the command's usage line, saving a --help call", async () => {
  const r = await run(["add"]);
  expect(r.error?.hint).toBe(
    'Usage: todo add <title> [flags]. Run "todo add --help" for flags and examples.',
  );
  expect((await run(["add", "x", "--priority"])).error?.hint).toMatch(
    /^Usage: todo add <title> \[flags\]/,
  );
});

test("--fields naming a path outside the output schema fails before the command runs", async () => {
  const r = await run(["add", "A", "--fields", "titel"]);
  expect(r.exitCode).toBe(2);
  expect(r.error?.code).toBe("UNKNOWN_FIELD");
  expect(r.error?.hint).toMatch(/title/);
  expect((await run(["list", "--fields", "todos.id"])).error?.code).toBe("UNKNOWN_FIELD");
  expect((await run(["list", "--fields", "idd"])).error?.hint).toMatch(/\bid\b/);
  expect((await run(["list"])).data.length).toBe(0);
  expect((await run(["list", "--fields", "id.x"])).error?.code).toBe("UNKNOWN_FIELD");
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
        examples: [{ input: {} }],
        run: () => ({ b: 1 }),
      }),
      loose: defineCommand({
        description: "Loose.",
        input: z.object({}),
        output: z.looseObject({ a: z.number() }),
        examples: [{ input: {} }],
        run: () => ({ a: 1, b: 2 }),
      }),
    },
  });
  expect((await open.run(["union", "--fields", "b"])).data).toEqual({
    b: 1,
  });
  expect((await open.run(["loose", "--fields", "b"])).data).toEqual({
    b: 2,
  });
});

test("invalid input names every bad flag and exits 2", async () => {
  const r = await run(["add", "--priority", "urgent"]);
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "INVALID_INPUT",
    message: expect.stringMatching(/--title: required/),
    hint: expect.stringMatching(/todo add --help/),
    details: { issues: [{ flag: "--title" }, { flag: "--priority" }] },
  });
});

test("typos get a suggestion", async () => {
  const flag = await run(["add", "x", "--priorty", "high"]);
  expect(flag.error?.hint).toBe("Did you mean --priority?");
  const command = await run(["lst"]);
  expect(command.exitCode).toBe(2);
  expect(command.error?.hint).toBe('Did you mean "list"?');
});

test("a close spelling match is named before the synonym, without the JSON sentence", async () => {
  const shaped = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      draw: defineCommand({
        description: "Draw a shape.",
        input: z.object({ form: z.string().optional().describe("Shape") }),
        examples: [{ input: {} }],
        run: () => null,
      }),
    },
  });
  expect((await shaped.run(["draw", "--format", "json"])).error?.hint).toBe(
    "Did you mean --form or --json?",
  );
});

test("an unknown flag that is a common synonym hints the flag it meant", async () => {
  for (const argv of [
    ["list", "--output", "json"],
    ["list", "--format", "json"],
    ["list", "-o", "json"],
  ]) {
    const r = await run(argv);
    expect(r.error?.code).toBe("UNKNOWN_FLAG");
    expect(r.error?.hint).toMatch(/--json/);
    expect(r.error?.hint).toMatch(/piped output is already JSON/i);
  }
  for (const flag of ["--force", "-f", "--confirm"]) {
    expect((await run(["remove", "1", flag])).error?.hint).toMatch(/Did you mean --yes\?/);
  }
  expect((await run(["add", "x", "--force"])).error?.hint).toMatch(/^Valid flags/);
  for (const flag of ["--per-page", "--page-size", "--max", "--count", "-n"]) {
    expect((await run(["list", flag, "5"])).error?.hint).toMatch(
      /^Did you mean (--\w+ or )?--limit\?/,
    );
  }
  expect((await run(["list", "--max", "5"])).error?.hint).toBe("Did you mean --tag or --limit?");
  expect((await run(["add", "x", "--max", "5"])).error?.hint).toMatch(/^Valid flags/);
  expect((await run(["add", "x", "--prority", "high"])).error?.hint).toBe(
    "Did you mean --priority?",
  );
});

test("unquoted multi-word positional is rejected with a hint", async () => {
  const r = await run(["add", "Buy", "milk"]);
  expect(r.error?.code).toBe("UNEXPECTED_ARGUMENT");
});

test("a short flag is an unknown flag, not a positional value", async () => {
  const r = await run(["add", "-y"]);
  expect(r.exitCode).toBe(2);
  expect(r.error?.code).toBe("UNKNOWN_FLAG");
  expect(r.error?.hint).toMatch(/--yes/);
  expect(r.error?.hint).toMatch(/after --/);
  expect((await run(["add", "-Y"])).error?.hint).toMatch(/--yes/);
  expect((await run(["list", "--all"])).data.length).toBe(0);
});

test("a negative number and a dashed value after -- are still positionals", async () => {
  expect((await run(["done", "-3"])).error?.code).toBe("NOT_FOUND");
  expect((await run(["add", "--", "-y"])).data.title).toBe("-y");
});

test("domain errors carry code and hint; a missing todo exits 3", async () => {
  const r = await run(["done", "99"]);
  expect(r.exitCode).toBe(3);
  expect(r.error).toEqual({
    code: "NOT_FOUND",
    message: "No todo with id 99.",
    hint: "Run `todo list --all` to see valid ids.",
    retryable: false,
  });
});

test("destructive commands need --yes", async () => {
  await run(["add", "A"]);
  const blocked = await run(["remove", "1"]);
  expect(blocked.error?.code).toBe("CONFIRMATION_REQUIRED");
  expect((await run(["remove", "1", "--yes"])).data).toEqual({ removed: 1 });
});

test("help is plain text; examples are generated from typed inputs", async () => {
  const root = await run([]);
  expect(root.exitCode).toBe(0);
  expect(root.stdout).toMatch(/remove\s+Permanently delete a todo\. \(destructive\)/);
  const add = await run(["add", "--help"]);
  expect(add.stdout).toMatch(/Usage: todo add <title> \[flags\]/);
  expect(add.stdout).toMatch(/--priority <low\|medium\|high>\s+Urgency \(default: "medium"\)/);
  expect(add.stdout).toMatch(/todo add 'File taxes' --priority high --tags money --tags q4/);
  expect((await run(["remove", "--help"])).stdout).toMatch(/todo remove 3\n/);
});

test("a destructive command's examples carry no confirmation flag", async () => {
  expect((await run(["remove", "--schema"])).data.examples).toEqual([
    { line: "todo remove 3", argv: ["remove", "3"] },
  ]);
});

test("help <command> prints the same help as --help", async () => {
  expect((await run(["help"])).stdout).toBe((await run(["--help"])).stdout);
  const add = await run(["help", "add"]);
  expect(add.exitCode).toBe(0);
  expect(add.stdout).toBe((await run(["add", "--help"])).stdout);
});

test("help <path> works for a nested group and its commands", async () => {
  const nested = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      issue: {
        create: defineCommand({
          description: "Create an issue.",
          input: z.object({}),
          examples: [{ input: {} }],
          run: () => null,
        }),
      },
    },
  });
  const group = await nested.run(["help", "issue"]);
  expect(group.stdout).toMatch(/Usage: x issue <command> \[flags\]/);
  expect(group.stdout).toBe((await nested.run(["issue", "--help"])).stdout);
  const command = await nested.run(["help", "issue", "create"]);
  expect(command.stdout).toMatch(/Usage: x issue create \[flags\]/);
});

test("root help names both ways to get a command's help", async () => {
  expect((await run([])).stdout).toMatch(
    /Run "todo <command> --help" or "todo help <command>" for a command's flags and examples\./,
  );
});

test("a CLI with its own help command runs it instead of the alias", async () => {
  const own = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      help: defineCommand({
        description: "Open the manual.",
        input: z.object({}),
        examples: [{ input: {} }],
        run: () => "manual",
      }),
    },
  });
  expect((await own.run(["help"])).data).toBe("manual");
  expect((await own.run(["--help"])).stdout).not.toMatch(/x help <command>/);
});

test("help reads as --help only as the first name of the path", async () => {
  const r = await run(["help", "help", "add"]);
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({ code: "UNKNOWN_COMMAND", message: 'Unknown command "help".' });
  expect((await run(["help", "add", "false"])).stdout).toBe((await run(["add", "--help"])).stdout);
});

test("help with an unknown path fails as UNKNOWN_COMMAND with a hint", async () => {
  const r = await run(["help", "ad"]);
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({ code: "UNKNOWN_COMMAND", hint: 'Did you mean "add"?' });
});

test("command help names --fields and points to the output contract", async () => {
  const help = (await run(["add", "--help"])).stdout;
  expect(help).toMatch(/--fields <value>\s+Comma-separated dot-paths to keep in the result/);
  expect(help).toMatch(/Run "todo --help" for the output format and exit codes\./);
  expect((await run([])).stdout).toMatch(/--fields <value>\s+.*not checked in a dry run/);
});

test("--schema exposes JSON Schema for one command or all", async () => {
  const one = (await run(["add", "--schema"])).data;
  expect(one.input.required).toEqual(["title"]);
  expect(one.output.properties.id.type).toBe("integer");
  const all = (await run(["--schema"])).data;
  expect(all.commands).toMatchObject([
    { command: "add" },
    { command: "list" },
    { command: "done" },
    { command: "remove" },
  ]);
});

test("--schema lists each example as its line and the argv after the CLI name", async () => {
  const add = (await run(["add", "--schema"])).data;
  expect(add.examples).toEqual([
    { line: "todo add 'Buy milk'", argv: ["add", "Buy milk"] },
    {
      line: "todo add 'File taxes' --priority high --tags money --tags q4",
      argv: ["add", "File taxes", "--priority", "high", "--tags", "money", "--tags", "q4"],
    },
  ]);
  const byArgv = await run(add.examples[0].argv);
  await run(["remove", "1", "--yes"]);
  const byLine = await run(["add", "Buy milk"]);
  expect(byArgv.stdout).toBe(byLine.stdout);
});

test("--schema marks the List Command with its limit and no other command", async () => {
  const { commands } = (await run(["--schema"])).data;
  expect(commands.map((c: { command: string; list?: unknown }) => [c.command, c.list])).toEqual([
    ["add", undefined],
    ["list", { limit: 50 }],
    ["done", undefined],
    ["remove", undefined],
  ]);
});

test("todo done and remove publish NOT_FOUND with exit code 3", async () => {
  for (const command of ["done", "remove"]) {
    expect((await run([command, "--schema"])).data.errors).toEqual({
      NOT_FOUND: { exitCode: 3, description: expect.any(String) },
    });
  }
});

test("TTY mode renders for humans and sends errors to stderr", async () => {
  const ok = await run(["add", "A"], { isTTY: true });
  expect(ok.stdout).toBe("Added #1: A");
  const bad = await run(["done", "9"], { isTTY: true });
  expect(bad.stdout).toBe("");
  expect(bad.stderr).toMatch(/error \[NOT_FOUND\]: No todo with id 9\.\n {2}hint:/);
});

test("nested groups, logs on stderr, object flags, output validation", async () => {
  const nested = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      issue: {
        create: defineCommand({
          description: "Create an issue.",
          input: z.object({
            meta: z.object({ a: z.number() }).describe("Metadata"),
          }),
          examples: [{ input: { meta: { a: 1 } } }],
          run: ({ meta }, ctx) => {
            ctx.log("working");
            return meta;
          },
        }),
        broken: defineCommand({
          description: "Broken.",
          input: z.object({}),
          output: z.object({ id: z.number() }),
          examples: [{ input: {} }],
          run: () => ({ id: "1" as unknown as number }),
        }),
      },
    },
  });
  const r = await nested.run(["issue", "create", "--meta", '{"a":1}']);
  expect(r.stdout).toBe('{"a":1}');
  expect(r.stderr).toBe("working");
  expect((await nested.run(["issue"])).stdout).toMatch(/issue create\s+Create an issue\./);
  const broken = await nested.run(["issue", "broken"]);
  expect(broken.exitCode).toBe(1);
  expect(broken.error?.code).toBe("OUTPUT_INVALID");
});

test("--json=true selects JSON output even when the command is unknown", async () => {
  const r = await run(["--json=true", "lsit"], { isTTY: true });
  expect(r.exitCode).toBe(2);
  expect(r.error?.code).toBe("UNKNOWN_COMMAND");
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
        examples: [{ input: {} }],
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

test("--json as the value of a flag does not switch a TTY to JSON", async () => {
  const r = await run(["add", "--title", "--json"], { isTTY: true });
  expect(r.stdout).toBe("Added #1: --json");
});

test("a switch followed by true or false is a usage error, and nothing is created", async () => {
  for (const argv of [
    ["add", "--json", "false"],
    ["add", "--dry-run", "true"],
  ]) {
    const r = await run(argv);
    expect(r.exitCode).toBe(2);
    expect(r.error?.code).toBe("UNEXPECTED_ARGUMENT");
  }
  expect((await run(["list", "--all"])).data).toEqual([]);
});

test("a switch followed by true or false gets a hint naming the switch's forms", async () => {
  const r = await run(["list", "--all", "false"]);
  expect(r.error).toMatchObject({
    code: "UNEXPECTED_ARGUMENT",
    hint: "--all takes no value: write --all, or --all=false.",
  });
});

test("a global switch before the command is judged by the argument right after it", async () => {
  expect((await run(["--json", "false", "list"])).error).toMatchObject({
    code: "UNEXPECTED_ARGUMENT",
    hint: "--json takes no value: write --json, or --json=false.",
  });
  expect((await run(["--json", "add", "false"])).data.title).toBe("false");
});

test("-h followed by true or false fails as --help does", async () => {
  for (const argv of [
    ["add", "-h", "false"],
    ["-h", "false", "add"],
  ]) {
    expect((await run(argv)).error).toMatchObject({
      code: "UNEXPECTED_ARGUMENT",
      hint: "--help takes no value: write --help, or --help=false.",
    });
  }
  expect((await run(["-h", "add"])).stdout).toBe((await run(["add", "--help"])).stdout);
});

test("a switch's own forms and a literal true after -- keep working", async () => {
  expect((await run(["list", "--all=false"])).exitCode).toBe(0);
  expect((await run(["list", "--no-all"])).exitCode).toBe(0);
  expect((await run(["add", "--", "true"])).data.title).toBe("true");
});

test("--json followed by false still selects JSON output for the error", async () => {
  const r = await run(["list", "--json", "false"], { isTTY: true });
  expect(r.exitCode).toBe(2);
  expect(JSON.parse(r.stderr.trim().split("\n").at(-1) ?? "")).toMatchObject({
    error: { code: "UNEXPECTED_ARGUMENT" },
  });
});
