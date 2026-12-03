import { execFileSync } from "node:child_process";

import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand } from "../src/index.ts";

const add = defineCommand({
  description: "Add a todo.",
  input: z.object({
    title: z.string().describe("What to do"),
    priority: z.enum(["low", "medium", "high"]).default("medium").describe("Urgency"),
    tags: z.array(z.string()).default([]).describe("Labels"),
  }),
  positionals: ["title"],
  examples: [
    { input: { title: "Buy milk" } },
    {
      description: "Urgent, with two tags",
      input: { title: "File taxes", priority: "high", tags: ["money", "q4"] },
    },
  ],
  run: (input) => input,
});

const list = defineCommand({
  description: "List todos.",
  input: z.object({ all: z.boolean().default(false).describe("Include done ones") }),
  examples: [{ input: {} }],
  run: () => [],
});

const cli = createCli({ name: "todo", version: "1.2.3", commands: { add, list } });

test("no args prints root help as plain text, listing each command", async () => {
  const r = await cli.run([]);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toBe("");
  expect(r.stdout).toMatch(/^todo 1\.2\.3\n/);
  expect(r.stdout).toMatch(/Usage: todo <command> \[flags\]/);
  expect(r.stdout).toMatch(/Commands:\n {2}add {3}Add a todo\.\n {2}list {2}List todos\./);
});

test("command help shows usage, flags with their type and default, and examples rendered from typed input", async () => {
  const r = await cli.run(["add", "--help"]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toMatch(/^Usage: todo add <title> \[flags\]\n\nAdd a todo\.\n/);
  expect(r.stdout).toMatch(/--title <string> {2,}What to do \(required, positional 1\)/);
  expect(r.stdout).toMatch(/--priority <low\|medium\|high> {2,}Urgency \(default: "medium"\)/);
  expect(r.stdout).toContain(
    `--tags <string>               Labels (default: []); takes several values: repeat it (--tags a --tags b), separate them with commas (--tags a,b), or pass a JSON array for an item holding a comma (--tags '["a,b"]'); put -- before a word that is a positional`,
  );
  expect(r.stdout).toMatch(
    /Examples:\n {2}todo add 'Buy milk'\n {2}# Urgent, with two tags\n {2}todo add 'File taxes' --priority high --tags money --tags q4\n/,
  );
  expect(r.stdout).toMatch(/Run "todo --help" for the output format and exit codes\.$/);
});

test("--help on the root prints root help", async () => {
  expect((await cli.run(["--help"])).stdout).toBe((await cli.run([])).stdout);
});

const stdoutOf = async (argv: string[], on = cli) => {
  const r = await on.run(argv);
  expect(r.error).toBeUndefined();
  return r.stdout;
};

test("help and -h read as --help, before or after the command", async () => {
  const addHelp = await stdoutOf(["add", "--help"]);
  expect(await stdoutOf(["help"])).toBe(await stdoutOf(["--help"]));
  expect(await stdoutOf(["help", "add"])).toBe(addHelp);
  expect(await stdoutOf(["-h", "add"])).toBe(addHelp);
  expect(await stdoutOf(["add", "-h"])).toBe(addHelp);
});

test("help <command> --help prints the command's help, since the alias's --help is not one the caller gave", async () => {
  expect(await stdoutOf(["help", "add", "--help"])).toBe(await stdoutOf(["add", "--help"]));
  expect((await cli.run(["add", "--help", "--help"])).error?.code).toBe("REPEATED_FLAG");
});

test("help reads as --help only as the first name of the path", async () => {
  const r = await cli.run(["help", "help", "add"]);
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "UNKNOWN_COMMAND",
    message: 'Unknown command "todo help".',
  });
  expect(await stdoutOf(["help", "add", "false"])).toBe(await stdoutOf(["add", "--help"]));
});

test("help <path> with other words is exactly <path> --help with them", async () => {
  const same = async (alias: string[], spelled: string[]) => {
    const [a, b] = [await cli.run(alias), await cli.run(spelled)];
    expect(a).toEqual(b);
    return a;
  };
  expect((await same(["--bogus", "help", "add"], ["--bogus", "add", "--help"])).error?.code).toBe(
    "UNKNOWN_FLAG",
  );
  expect((await same(["help", "add", "a", "b"], ["add", "--help", "a", "b"])).error?.code).toBe(
    "UNEXPECTED_ARGUMENT",
  );
  const schema = await same(["--schema", "help", "add"], ["add", "--help", "--schema"]);
  expect(schema.data).toEqual((await cli.run(["add", "--schema"])).data);
});

const nested = createCli({
  name: "x",
  version: "1.0.0",
  commands: { issue: { create: list, close: add } },
});

test("a group path prints the group's help, also through help and --help", async () => {
  const group = await stdoutOf(["issue"], nested);
  expect(group).toMatch(
    /^Usage: x issue <command> \[flags\]\n\nCommands:\n {2}issue create {2}List/,
  );
  expect(await stdoutOf(["help", "issue"], nested)).toBe(group);
  expect(await stdoutOf(["issue", "--help"], nested)).toBe(group);
  expect(await stdoutOf(["help", "issue", "create"], nested)).toMatch(
    /^Usage: x issue create \[flags\]/,
  );
});

test("root help names both ways to get a command's help", async () => {
  expect(await stdoutOf([])).toMatch(
    /Run "todo <command> --help" or "todo help <command>" for a command's flags and examples\./,
  );
});

test("a CLI with its own help command runs it, and root help leaves the alias out", async () => {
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
  const root = await stdoutOf(["--help"], own);
  expect(root).toMatch(/Run "x <command> --help" for a command's flags and examples\./);
});

const show = defineCommand({
  description: "Show one todo.",
  input: z.object({ id: z.number().int().describe("Todo id") }),
  output: z.object({ id: z.number().int(), title: z.string() }),
  positionals: ["id"],
  errors: { NOT_FOUND: { exit: "notFound", description: "No todo has that id." } },
  examples: [{ input: { id: 3 } }],
  run: ({ id }) => ({ id, title: "A" }),
});

const described = createCli({ name: "todo", version: "1.2.3", commands: { add, list, show } });

const schemaOf = async (argv: string[], on = described): Promise<Record<string, unknown>> => {
  const r = await on.run([...argv, "--schema"]);
  expect(r.exitCode).toBe(0);
  return z.record(z.string(), z.unknown()).parse(r.data);
};

test("<cmd> --schema describes the command with input and output JSON Schema", async () => {
  expect(await schemaOf(["show"])).toEqual({
    command: "show",
    description: "Show one todo.",
    usage: "todo show <id> [flags]",
    effect: "read",
    positionals: ["id"],
    input: expect.objectContaining({
      required: ["id"],
      properties: { id: expect.objectContaining({ type: "integer" }) },
    }),
    output: expect.objectContaining({ required: ["id", "title"] }),
    errors: { NOT_FOUND: { exitCode: 3, description: "No todo has that id." } },
    examples: [{ line: "todo show 3", argv: ["show", "3"] }],
  });
  const listed = await schemaOf(["list"]);
  expect(listed).not.toHaveProperty("errors");
  expect(listed).not.toHaveProperty("output");
  expect(listed).not.toHaveProperty("positionals");
});

test("--schema lists examples as { line, argv }", async () => {
  const { examples } = await schemaOf(["add"]);
  expect(examples).toEqual([
    { line: "todo add 'Buy milk'", argv: ["add", "Buy milk"] },
    {
      line: "todo add 'File taxes' --priority high --tags money --tags q4",
      argv: ["add", "File taxes", "--priority", "high", "--tags", "money", "--tags", "q4"],
    },
  ]);
});

test("help and --schema of a command without examples have no Examples section and no examples key", async () => {
  const ping = defineCommand({ description: "Ping.", input: z.object({}), run: () => null });
  const bare = createCli({ name: "todo", version: "1.2.3", commands: { ping } });
  const help = await bare.run(["ping", "--help"]);
  expect(help.exitCode).toBe(0);
  expect(help.stdout).not.toContain("Examples:");
  expect(help.stdout).toMatch(/^Usage: todo ping \[flags\]\n\nPing\.\n\nAlso:\n/);
  const [described] = z
    .object({ commands: z.array(z.record(z.string(), z.unknown())) })
    .parse(bare.schema()).commands;
  expect(described).not.toHaveProperty("examples");
  expect((await bare.run(["ping", "--schema"])).data).not.toHaveProperty("examples");
});

/** The words a POSIX shell gives `line`, after the CLI name. */
const shellWords = (line: string): string[] =>
  execFileSync("sh", ["-c", `printf '%s\\0' ${line}`], { encoding: "utf8" })
    .split("\0")
    .slice(1, -1);

test("an example's line, split by a shell, is its argv, and runs to its input", async () => {
  const quoted = { title: "O'Brien's list", tags: ["a b", "c"] };
  const quoting = createCli({
    name: "todo",
    version: "1.2.3",
    commands: {
      add: defineCommand({ ...add, examples: [{ input: quoted }, { input: { title: "x y" } }] }),
    },
  });
  const examples = z
    .array(z.object({ line: z.string(), argv: z.array(z.string()) }))
    .parse((await schemaOf(["add"], quoting)).examples);
  for (const { line, argv } of examples) expect(shellWords(line)).toEqual(argv);
  const ran = await quoting.run(shellWords(examples[0]?.line ?? ""));
  expect(ran.data).toEqual({ ...quoted, priority: "medium" });
});

test("an example's word that starts with = is quoted, so zsh does not expand it to a command's path", async () => {
  const equals = createCli({
    name: "todo",
    version: "1.2.3",
    commands: { add: defineCommand({ ...add, examples: [{ input: { title: "=ls" } }] }) },
  });
  const [example] = z
    .array(z.object({ line: z.string(), argv: z.array(z.string()) }))
    .parse((await schemaOf(["add"], equals)).examples);
  expect(example?.line).toBe("todo add '=ls'");
  expect(shellWords(example?.line ?? "")).toEqual(example?.argv);
});

test("root --schema lists the commands in definition order and the framework's Error Codes once", async () => {
  const root = await schemaOf([]);
  expect(root).toMatchObject({
    name: "todo",
    version: "1.2.3",
    globalFlags: expect.objectContaining({
      "--help": expect.any(String),
      "--json": expect.any(String),
    }),
    errors: expect.objectContaining({
      INTERNAL: { exitCode: 1, description: expect.any(String) },
      UNKNOWN_FLAG: { exitCode: 2, description: expect.any(String) },
      OUTPUT_INVALID: { exitCode: 1, description: expect.any(String) },
      UNAVAILABLE: { exitCode: 4, description: expect.any(String) },
      UNSAFE_METHOD_IN_PLAN: { exitCode: 1, description: expect.any(String) },
    }),
  });
  expect(
    z.array(z.object({ command: z.string(), effect: z.string() })).parse(root.commands),
  ).toEqual([
    expect.objectContaining({ command: "add", effect: "read" }),
    expect.objectContaining({ command: "list", effect: "read" }),
    expect.objectContaining({ command: "show", effect: "read" }),
  ]);
  expect(root.errors).not.toHaveProperty("NOT_FOUND");
});

test("a group's --schema lists only the commands under it", async () => {
  const group = await schemaOf(["issue"], nested);
  expect(z.array(z.object({ command: z.string() })).parse(group.commands)).toEqual([
    expect.objectContaining({ command: "issue create" }),
    expect.objectContaining({ command: "issue close" }),
  ]);
});

test("--version of a CLI given a version prints it with no docs folder or changelog", async () => {
  const piped = await cli.run(["--version"]);
  expect(piped).toMatchObject({
    exitCode: 0,
    stdout: '{"version":"1.2.3","docs":null,"changelog":null,"latest":null,"upToDate":null}',
    data: { version: "1.2.3", docs: null, changelog: null, latest: null, upToDate: null },
  });
  expect((await cli.run(["--version"], { isTTY: true })).stdout).toBe("1.2.3");
});

test("command help lists the declared Error Codes with their exit code, and none when it declares none", async () => {
  expect(await stdoutOf(["show", "--help"], described)).toMatch(
    /\n\nErrors:\n {2}NOT_FOUND {2}3 {2}No todo has that id\.\n\n/,
  );
  expect(await stdoutOf(["list", "--help"], described)).not.toMatch(/Errors:/);
});

test("root help lists the global flags and states the output contract and exit codes", async () => {
  const root = await stdoutOf([]);
  expect(root).toMatch(/Global flags:\n(.*\n)*? {2}--json +Print JSON: data on stdout/);
  expect(root).toMatch(/--version +Print the version/);
  expect(root).toMatch(
    /success prints its data as one JSON value on stdout, null when there is none/,
  );
  expect(root).toMatch(/A failure prints nothing on stdout; the last line of stderr is \{"error"/);
  expect(root).toMatch(
    /A list with more items, a job still running when its wait ends, or a write still waiting also writes \{"next":\{"command","cursor"\?\}\}, the call that continues the result, as the last line of stderr/,
  );
  expect(root).toMatch(/0 ok, 1 failure, 2 usage, 3 not found, 4 retryable, 5 permission/);
  expect(root).not.toMatch(/"ok"/);
});

test("root help says every Command Line it prints is quoted for POSIX sh", async () => {
  const root = await stdoutOf([]);
  expect(root).toMatch(
    /Every Command Line it prints is quoted for POSIX sh \(sh, bash, zsh, Git Bash\), not PowerShell or cmd\.exe/,
  );
});

test("command help lists the global flags the command takes, without --help", async () => {
  const help = await stdoutOf(["add", "--help"]);
  expect(help).toMatch(/Also:\n {2}--schema +Print commands/);
  expect(help).toMatch(/ {2}--json +Print JSON/);
  expect(help).not.toMatch(/ {2}--help /);
});

test("help names a union of string schemas <string> and renders its example bare", async () => {
  const dated = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      due: defineCommand({
        description: "Set a due date.",
        input: z.object({
          due: z.union([z.iso.date(), z.literal("none")]).describe("Due date"),
        }),
        examples: [{ input: { due: "2026-12-01" } }],
        run: () => null,
      }),
    },
  });
  const help = await stdoutOf(["due", "--help"], dated);
  expect(help).toMatch(/--due <string> +Due date \(required\)/);
  expect(help).toMatch(/\n {2}x due --due 2026-12-01\n/);
});

test("help shows a boolean that only takes false in the form the parser accepts", async () => {
  const off = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      sync: defineCommand({
        description: "Sync.",
        input: z.object({
          disabled: z.literal(false).optional().describe("Turn off"),
          dry: z.literal(true).optional().describe("Only look"),
        }),
        examples: [{ input: { disabled: false } }],
        run: (input) => input,
      }),
    },
  });
  const help = await stdoutOf(["sync", "--help"], off);
  expect(help).toMatch(/\n {2}--no-disabled +Turn off \(optional\)\n {2}--dry +Only look/);
  expect((await off.run(["sync", "--no-disabled"])).data).toEqual({ disabled: false });
});

test("--version is taken at the root or a group, not with a command", async () => {
  expect((await nested.run(["issue", "--version"])).data).toEqual({
    version: "1.0.0",
    docs: null,
    changelog: null,
    latest: null,
    upToDate: null,
  });
  for (const argv of [
    ["list", "--version"],
    ["--version", "list"],
  ]) {
    expect((await cli.run(argv)).error?.code).toBe("UNKNOWN_FLAG");
  }
});

test("a CLI's description follows its name and version in root help, and is in --schema", async () => {
  const described = createCli({
    name: "todo",
    version: "1.2.3",
    description: "Track todos",
    commands: { add, list },
  });
  expect((await described.run([])).stdout).toMatch(/^todo 1\.2\.3 — Track todos\n/);
  expect((await described.run(["--schema"])).data).toMatchObject({
    name: "todo",
    version: "1.2.3",
    description: "Track todos",
  });
  expect((await cli.run(["--schema"])).data).not.toHaveProperty("description");
});

test("cli.schema() returns what root --schema prints", async () => {
  const described = createCli({
    name: "todo",
    version: "1.2.3",
    description: "Track todos",
    commands: { add, list },
  });
  const schema = described.schema();
  expect(schema).toMatchObject({
    name: "todo",
    version: "1.2.3",
    description: "Track todos",
    commands: [{ command: "add" }, { command: "list" }],
  });
  expect(schema).toEqual((await described.run(["--schema"])).data);
});
