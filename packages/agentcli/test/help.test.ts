import { execFileSync } from "node:child_process";

import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand, defineResource } from "../src/index.ts";

const add = defineCommand({
  summary: "Add a todo.",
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
  summary: "List todos.",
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
  expect(r.stdout).toMatch(/--tags <string>\.\.\. {2,}Labels \(default: \[\]\)\n/);
  expect(r.stdout).toMatch(
    /Examples:\n {2}todo add 'Buy milk'\n {2}# Urgent, with two tags\n {2}todo add 'File taxes' --priority high --tags money --tags q4\n/,
  );
  expect(r.stdout).toMatch(
    /Run "todo help output" for the output format and "todo help errors" for exit codes\.$/,
  );
});

test("root help lists each command by its Summary, and only its own help shows the description", async () => {
  const sync = defineCommand({
    summary: "Sync todos with the server.",
    description: "Pulls new todos first, then pushes local ones; a conflict keeps the newer.",
    input: z.object({}),
    run: () => null,
  });
  const summed = createCli({ name: "todo", version: "1.2.3", commands: { sync } });
  const root = (await summed.run([])).stdout;
  expect(root).toMatch(/Commands:\n {2}sync {2}Sync todos with the server\.\n/);
  expect(root).not.toContain("Pulls new todos");
  expect((await summed.run(["sync", "--help"])).stdout).toMatch(
    /^Usage: todo sync \[flags\]\n\nSync todos with the server\.\nPulls new todos first, then pushes local ones; a conflict keeps the newer\.\n/,
  );
});

test("root help lists one-word commands first, then each group under its name, and group help lists its own the same way", async () => {
  const leaf = (summary: string) =>
    defineCommand({ summary, input: z.object({}), run: () => null });
  const tracker = createCli({
    name: "t",
    version: "1.0.0",
    commands: {
      me: leaf("Show who you are."),
      issue: {
        list: leaf("List issues."),
        "bulk-update": leaf("Update several issues."),
        label: { add: leaf("Label an issue.") },
      },
      today: leaf("What is due today."),
      sprint: { show: leaf("Show a sprint.") },
    },
  });
  expect(await stdoutOf([], tracker)).toContain(
    [
      "Commands:",
      "  me     Show who you are.",
      "  today  What is due today.",
      "",
      "issue:",
      "  list         List issues.",
      "  bulk-update  Update several issues.",
      "  label add    Label an issue.",
      "",
      "sprint:",
      "  show  Show a sprint.",
      "",
    ].join("\n"),
  );
  expect(await stdoutOf(["issue"], tracker)).toMatch(
    /^Usage: t issue <command> \[flags\]\n\nCommands:\n {2}list {9}List issues\.\n {2}bulk-update {2}Update several issues\.\n\nlabel:\n {2}add {2}Label an issue\.\n/,
  );
});

test("command help leaves optional flags unmarked and says once, under Flags, how the flags that take several values take them", async () => {
  const label = defineCommand({
    summary: "Label issues.",
    input: z.object({
      labels: z.array(z.string()).describe("Labels to add"),
      assignees: z.array(z.string()).optional().describe("Who to assign"),
      note: z.string().optional().describe("A note"),
      meta: z.record(z.string(), z.string()).optional().describe("Extra fields"),
    }),
    run: () => null,
  });
  const help = await stdoutOf(
    ["label", "--help"],
    createCli({ name: "t", version: "1.0.0", commands: { label } }),
  );
  expect(help).toContain(
    [
      "Flags:",
      "  --labels <string>...     Labels to add (required)",
      "  --assignees <string>...  Who to assign",
      "  --note <string>          A note",
      "  --meta <key=value>...    Extra fields",
      "  --labels and --assignees each take several values: repeat it (--labels a --labels b), separate them with commas (--labels a,b), or pass a JSON array for an item holding a comma (--labels '[\"a,b\"]'); put -- before a word that is a positional.",
      "  --meta takes several pairs: repeat it (--meta a=1 --meta b=2) or pass a JSON object; each value is taken whole, commas included.",
      "",
    ].join("\n"),
  );
  expect(help).not.toContain("(optional)");
});

test("command help lists its own Error Codes and folds those of all its resources into one line naming the Help Topic", async () => {
  const api = defineResource({
    errors: {
      UNAUTHORIZED: { exit: "permission", description: "The API refused the credentials." },
      FORBIDDEN: { exit: "permission", description: "The API refused the call." },
    },
    create: () => ({}),
  });
  const session = defineResource({
    errors: { SIGNED_OUT: { exit: "permission", description: "Sign in first." } },
    create: () => ({}),
  });
  const pull = defineCommand({
    summary: "Pull.",
    input: z.object({}),
    uses: { api, session },
    errors: { EMPTY: { exit: "notFound", description: "Nothing to pull." } },
    run: () => null,
  });
  const help = await stdoutOf(
    ["pull", "--help"],
    createCli({ name: "s", version: "1.0.0", commands: { pull } }),
  );
  expect(help).toContain(
    [
      "Errors:",
      "  EMPTY  3  Nothing to pull.",
      '  Also: UNAUTHORIZED, FORBIDDEN (from api), SIGNED_OUT (from session); run "s help errors" for what they mean.',
      "",
    ].join("\n"),
  );
  expect(help).not.toContain("The API refused");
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
  expect(group).toMatch(/^Usage: x issue <command> \[flags\]\n\nCommands:\n {2}create {2}List/);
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
        summary: "Open the manual.",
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
  summary: "Show one todo.",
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
    summary: "Show one todo.",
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
  const ping = defineCommand({ summary: "Ping.", input: z.object({}), run: () => null });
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

test("root help lists the global flags and states the output and exit codes in two lines, pointing to the Help Topics", async () => {
  const root = await stdoutOf([]);
  expect(root).toMatch(/Global flags:\n(.*\n)*? {2}--json +Print JSON: data on stdout/);
  expect(root).toMatch(/--version +Print the version/);
  expect(root).toContain(
    [
      "Output: JSON on stdout when piped or with --json; errors, next pages and dry runs end stderr as one JSON line. Exit codes: 0 ok, 1 failure, 2 usage, 3 not found, 4 retryable, 5 permission.",
      'Run "todo help output" for the full contract and "todo help errors" for every error code.',
    ].join("\n"),
  );
  expect(root).not.toContain("success prints its data as one JSON value");
});

test("group help leaves out the output and exit codes", async () => {
  expect(await stdoutOf(["issue"], nested)).not.toMatch(/Output:|Exit codes/);
});

test("help output prints the output contract: streams, Framework Lines, quoting, cancellation and exit codes", async () => {
  const topic = await stdoutOf(["help", "output"]);
  expect(topic).toMatch(
    /success prints its data as one JSON value on stdout, null when there is none/,
  );
  expect(topic).toMatch(/A failure prints nothing on stdout; the last line of stderr is \{"error"/);
  expect(topic).toMatch(
    /A list with more items, a job still running when its wait ends, or a write still waiting also writes \{"next":\{"command","cursor"\?\}\}, the call that continues the result, as the last line of stderr/,
  );
  expect(topic).toMatch(
    /Every Command Line it prints is quoted for POSIX sh \(sh, bash, zsh, Git Bash\), not PowerShell or cmd\.exe/,
  );
  expect(topic).toMatch(/0 ok, 1 failure, 2 usage, 3 not found, 4 retryable, 5 permission/);
  expect(topic).not.toMatch(/"ok"/);
});

test("help <topic> takes no other words, and says so", async () => {
  for (const argv of [
    ["help", "output", "--json"],
    ["help", "errors", "extra"],
  ]) {
    const r = await cli.run(argv);
    expect(r.exitCode).toBe(2);
    expect(r.error).toMatchObject({
      code: "UNEXPECTED_ARGUMENT",
      message: `"todo help ${argv[1]}" takes no other words, got: ${argv[2]}`,
    });
  }
});

test("help errors lists the exit codes, the framework's Error Codes, and each resource's under its name", async () => {
  const api = defineResource({
    errors: {
      UNAUTHORIZED: { exit: "permission", description: "The API refused the credentials." },
    },
    create: () => ({}),
  });
  const pull = defineCommand({
    summary: "Pull.",
    input: z.object({}),
    uses: { api },
    errors: { EMPTY: { exit: "notFound", description: "Nothing to pull." } },
    run: () => null,
  });
  const push = defineCommand({
    summary: "Push.",
    input: z.object({}),
    uses: { api },
    run: () => null,
  });
  const synced = createCli({ name: "s", version: "1.0.0", commands: { pull, push } });
  const topic = await stdoutOf(["help", "errors"], synced);
  expect(topic).toMatch(/^Exit codes:\n {2}0 {2}ok\n {2}1 {2}failure\n {2}2 {2}usage\n/);
  expect(topic).toMatch(/Framework errors:\n(.*\n)*? {2}UNKNOWN_FLAG +2 {2}/);
  expect(topic).toContain("From api:\n  UNAUTHORIZED  5  The API refused the credentials.");
  expect(topic.match(/UNAUTHORIZED/g)).toHaveLength(1);
  expect(topic).not.toContain("EMPTY");
});

test("a top-level command or group named output or errors fails createCli, as the Help Topics have those names", () => {
  const ping = defineCommand({ summary: "Ping.", input: z.object({}), run: () => null });
  expect(() =>
    createCli({ name: "x", version: "1.0.0", commands: { output: ping, errors: { list: ping } } }),
  ).toThrow(
    [
      "Invalid command definitions:",
      '  output: Name "output" is a Help Topic\'s; name the command something else.',
      '  errors: Name "errors" is a Help Topic\'s; name the command something else.',
    ].join("\n"),
  );
  expect(() =>
    createCli({ name: "x", version: "1.0.0", commands: { issue: { output: ping } } }),
  ).not.toThrow();
});

test("a CLI with its own help command shows the Help Topics in root help, as help <topic> runs its command", async () => {
  const own = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      help: defineCommand({
        summary: "Open the manual.",
        input: z.object({}),
        run: () => "manual",
      }),
    },
  });
  const root = await stdoutOf(["--help"], own);
  expect(root).toMatch(/success prints its data as one JSON value on stdout/);
  expect(root).toMatch(/Exit codes:\n {2}0 {2}ok\n/);
  expect(root).not.toContain('"x help output"');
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
        summary: "Set a due date.",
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
        summary: "Sync.",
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
  expect(help).toMatch(/\n {2}--no-disabled +Turn off\n {2}--dry +Only look/);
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

const wide = createCli({
  name: "t",
  version: "1.0.0",
  commands: {
    sync: defineCommand({
      summary: "Sync todos with the server and report what changed.",
      input: z.object({ note: z.string().optional().describe("A note") }),
      run: () => null,
    }),
    wipe: defineCommand({
      summary: "Wipe.",
      effect: "destructive",
      target: "id",
      input: z.object({ id: z.string().describe("Id") }),
      plan: () => ({}),
      apply: () => null,
      output: z.null(),
    }),
  },
});

test("on a TTY, help wraps at the terminal's width with each wrapped line under its column", async () => {
  const root = (await wide.run([], { isTTY: true, columns: 40, env: { NO_COLOR: "1" } })).stdout;
  expect(root).toContain(
    [
      "Commands:",
      "  sync  Sync todos with the server and",
      "        report what changed.",
      "  wipe  Wipe. (destructive)",
    ].join("\n"),
  );
  expect(root.split("\n").every((line) => line.length <= 40)).toBe(true);
});

test("on a TTY, help wraps at 100 columns at most, and at 80 when the width is unknown", async () => {
  const lineLengths = async (columns?: number) =>
    (
      await wide.run(["help", "output"], {
        isTTY: true,
        env: { NO_COLOR: "1" },
        ...(columns && { columns }),
      })
    ).stdout
      .split("\n")
      .map((line) => line.length);
  expect(Math.max(...(await lineLengths(300)))).toBeLessThanOrEqual(100);
  expect(Math.max(...(await lineLengths(300)))).toBeGreaterThan(90);
  expect(Math.max(...(await lineLengths()))).toBeLessThanOrEqual(80);
});

test("piped, help does not wrap, so each row stays one line", async () => {
  const root = (await wide.run([], { columns: 40 })).stdout;
  expect(root).toContain("  sync  Sync todos with the server and report what changed.\n");
  expect((await wide.run(["help", "output"], { columns: 40 })).stdout.split("\n")).toHaveLength(1);
});

const BOLD = (text: string) => `\u001b[1m${text}\u001b[22m`;
const DIM = (text: string) => `\u001b[2m${text}\u001b[22m`;

test("on a TTY, headings and names are bold, and types, defaults and (destructive) dim", async () => {
  const root = (await wide.run([], { isTTY: true })).stdout;
  expect(root).toContain(`${BOLD("Commands:")}\n  ${BOLD("sync")}  Sync todos`);
  expect(root).toContain(`  ${BOLD("wipe")}  Wipe. ${DIM("(destructive)")}`);
  const help = (await wide.run(["wipe", "--help"], { isTTY: true })).stdout;
  expect(help).toContain(`  ${BOLD("--id")}${DIM(" <string>")}   Id ${DIM("(required)")}`);
});

test("NO_COLOR turns styling off on a TTY, FORCE_COLOR turns it on piped, and piped help holds no escape codes", async () => {
  const styled = (text: string) => text.includes("\u001b[");
  expect(styled((await wide.run([], { isTTY: true, env: { NO_COLOR: "1" } })).stdout)).toBe(false);
  expect(styled((await wide.run([], { isTTY: true, env: { NO_COLOR: "" } })).stdout)).toBe(true);
  expect(styled((await wide.run([], { env: { FORCE_COLOR: "1" } })).stdout)).toBe(true);
  expect(styled((await wide.run([])).stdout)).toBe(false);
});
