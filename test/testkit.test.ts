import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";
import { checkConformance } from "../src/testkit/index.ts";

const todo = ["node", fileURLToPath(new URL("../example/todo.ts", import.meta.url))];

test("the example CLI passes every output check", async () => {
  const { ran, failures } = await checkConformance({ command: todo });
  expect(failures).toEqual([]);
  expect(ran).toEqual([
    "deadline",
    "help",
    "stdout-json",
    "error-line",
    "internal-error",
    "undeclared-code",
    "no-ansi",
    "usage-exit",
    "stdin-closed",
    "pipe-closed",
  ]);
});

const SCHEMA = {
  name: "fake",
  version: "1.0.0",
  globalFlags: {},
  errors: { INTERNAL: { exitCode: 1, description: "Crashed." } },
  commands: [
    {
      command: "show",
      effect: "read",
      errors: { NOT_FOUND: { exitCode: 3, description: "No such item." } },
      examples: [{ line: "fake show 'a b'", argv: ["show", "a b"] }],
    },
    { command: "make", effect: "write", examples: [{ line: "fake make", argv: ["make"] }] },
    { command: "wipe", effect: "destructive", examples: [{ line: "fake wipe", argv: ["wipe"] }] },
  ],
};

// macOS adds this to every process's environment.
const NODE_ADDED = new Set(["__CF_USER_TEXT_ENCODING"]);

let scratch: string;
let log: string;
beforeEach(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), "testkit-fake-")));
  log = join(scratch, "calls.ndjson");
});
afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

const CONFORMING_USAGE = `
if (argv[0] === "--help") { out("Usage: fake <command>"); process.exit(0); }
if (!["show", "make", "wipe"].includes(argv[0]) || argv.some((a) => a.startsWith("--") && a !== "--dry-run")) {
  fail("USAGE", 2);
  process.exit();
}`;

/**
 * A binary that answers `--schema` with `schema`, logs each other call, answers `--help` and usage
 * errors with `usage`, then runs `body`.
 */
async function fake(
  body: string,
  { usage = CONFORMING_USAGE, schema = JSON.stringify(SCHEMA) } = {},
): Promise<string[]> {
  const file = join(scratch, "fake.mjs");
  await writeFile(
    file,
    `import { appendFileSync, existsSync, fstatSync } from "node:fs";
const argv = process.argv.slice(2);
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error) => { if (error.code !== "EPIPE") throw error; });
}
if (argv[0] === "--schema") {
  process.stdout.write(${JSON.stringify(schema)});
  process.exit(0);
}
const stdin = fstatSync(0).isCharacterDevice() ? "eof" : "pipe";
appendFileSync(process.env.FAKE_LOG, JSON.stringify({ argv, stdin, pid: process.pid, cwd: process.cwd(), env: process.env }) + "\\n");
const out = (text) => process.stdout.write(text + "\\n");
const err = (text) => process.stderr.write(text + "\\n");
const fail = (code, exitCode) => {
  err(JSON.stringify({ error: { code, message: "Failed.", retryable: false } }));
  process.exitCode = exitCode;
};
${usage}
${body}
`,
  );
  return [process.execPath, file];
}

interface Logged {
  argv: string[];
  stdin: "eof" | "pipe";
  pid: number;
  cwd: string;
  env: Record<string, string>;
}

async function calls(): Promise<Logged[]> {
  const text = await readFile(log, "utf8");
  return text
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Logged);
}

const EXAMPLE_COMMANDS = new Set(SCHEMA.commands.map((c) => c.command));

/** The calls that run an example under the default conditions. */
async function exampleCalls(): Promise<Logged[]> {
  return (await calls()).filter((c) => EXAMPLE_COMMANDS.has(c.argv[0] ?? "") && c.stdin === "eof");
}

async function withParentEnv(vars: Record<string, string>, body: () => Promise<unknown>) {
  const saved = Object.keys(vars).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, vars);
  try {
    await body();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const check = async (body: string, options?: Parameters<typeof fake>[1]) =>
  checkConformance({ command: await fake(body, options), env: { FAKE_LOG: log } });

test("a binary that conforms has no failures", async () => {
  const { failures } = await check('out("{}")');
  expect(failures).toEqual([]);
});

test("two JSON values or a log line on stdout fail stdout-json, naming the argv", async () => {
  for (const body of ['out("1"); out("2")', 'out("loading..."); out("{}")']) {
    const { failures } = await check(body);
    expect(failures.filter((f) => f.check === "stdout-json")).toContainEqual(
      expect.objectContaining({ check: "stdout-json", argv: ["show", "a b"] }),
    );
  }
});

const errorLineFailures = async (body: string) =>
  (await check(body)).failures.filter((f) => f.check === "error-line");

test("a failure with text on stdout fails error-line", async () => {
  expect(await errorLineFailures('out("oops"); fail("NOT_FOUND", 3)')).toContainEqual(
    expect.objectContaining({ argv: ["show", "a b"], actual: "oops\n" }),
  );
});

test("a failure whose last stderr line is not an Error Line fails error-line", async () => {
  expect(
    await errorLineFailures('fail("NOT_FOUND", 3); err("at main (cli.js:1:1)")'),
  ).toContainEqual(
    expect.objectContaining({ argv: ["show", "a b"], actual: "at main (cli.js:1:1)" }),
  );
  expect(await errorLineFailures("process.exitCode = 1")).toHaveLength(3);
});

test("a failure whose exit code is not its code's Exit Class fails error-line", async () => {
  expect(await errorLineFailures('fail("NOT_FOUND", 1)')).toEqual([
    expect.objectContaining({ argv: ["show", "a b"], actual: "exit code 1" }),
  ]);
  expect(await errorLineFailures('fail("INTERNAL", 2)')).toHaveLength(3);
  expect(
    await errorLineFailures(
      'fail(argv[0] === "show" ? "NOT_FOUND" : "INTERNAL", argv[0] === "show" ? 3 : 1)',
    ),
  ).toEqual([]);
});

test("an ANSI escape on stdout or stderr fails no-ansi", async () => {
  for (const body of ['out("\\u001b[32m{}\\u001b[0m")', 'err("\\u001b[2Kworking"); out("{}")']) {
    const { failures } = await check(body);
    expect(failures.filter((f) => f.check === "no-ansi")).toHaveLength(3);
  }
});

test("write and destructive examples run only with --dry-run", async () => {
  await check('out("{}")');
  const argvs = new Set((await exampleCalls()).map((c) => JSON.stringify(c.argv)));
  expect([...argvs].sort()).toEqual([
    JSON.stringify(["make", "--dry-run"]),
    JSON.stringify(["show", "a b"]),
    JSON.stringify(["wipe", "--dry-run"]),
  ]);
});

test("a call sees only PATH, HOME, XDG_CONFIG_HOME and the caller's env", async () => {
  await withParentEnv({ TESTKIT_LEAK: "secret" }, () => check('out("{}")'));
  for (const { env } of await calls()) {
    expect(
      Object.keys(env)
        .filter((key) => !NODE_ADDED.has(key))
        .sort(),
    ).toEqual(["FAKE_LOG", "HOME", "PATH", "XDG_CONFIG_HOME"]);
    expect(env.HOME).not.toBe(homedir());
  }
});

const LEAK_DETECTOR = `
const config = process.env.XDG_CONFIG_HOME ?? process.env.HOME + "/.config";
if (existsSync(config + "/fake/.env")) out("leaked");
out("{}");`;

test("an env file under the caller's config folder never reaches a run", async () => {
  const config = join(scratch, "config");
  await mkdir(join(config, "fake"), { recursive: true });
  await writeFile(join(config, "fake", ".env"), "TOKEN=secret\n");
  await withParentEnv({ HOME: scratch, XDG_CONFIG_HOME: config }, async () => {
    expect((await check(LEAK_DETECTOR)).failures).toEqual([]);
    const passed = await checkConformance({
      command: await fake(LEAK_DETECTOR),
      env: { FAKE_LOG: log, XDG_CONFIG_HOME: config },
    });
    expect(passed.failures).not.toEqual([]);
  });
});

test("with no cwd, every call runs in the temporary folder", async () => {
  await check('out("{}")');
  for (const { cwd, env } of await calls()) {
    expect(env.HOME).toMatch(/\S/);
    expect(basename(cwd)).toBe(basename(env.HOME ?? ""));
  }
});

test("each example is spawned once for the output checks and judged by each", async () => {
  const { ran, failures } = await check(
    'if (argv[0] === "show") { out("x"); out("\\u001b[1m"); } else { out("{}") }',
  );
  expect((await exampleCalls()).filter((c) => c.argv[0] === "show")).toHaveLength(3);
  expect(failures.map((f) => [f.check, f.argv])).toEqual([
    ["stdout-json", ["show", "a b"]],
    ["no-ansi", ["show", "a b"]],
  ]);
  expect(ran).toEqual([
    "deadline",
    "help",
    "stdout-json",
    "no-ansi",
    "usage-exit",
    "stdin-closed",
    "pipe-closed",
  ]);
});

const DEADLINE_TEST_MS = 20_000;

test(
  "a call that never exits is killed and fails deadline, and stdin-closed for its stdin call",
  async () => {
    const { ran, failures } = await check(
      'if (argv[0] === "show") { out("partial \\u001b[1m"); setInterval(() => {}, 1000); } else out("{}");',
    );
    expect(failures).toEqual([
      {
        check: "deadline",
        argv: ["show", "a b"],
        expected: "exits within 10000 ms",
        actual: "still running; killed",
      },
      {
        check: "stdin-closed",
        argv: ["show", "a b"],
        expected: "exits within 10000 ms with stdin an open pipe nobody writes",
        actual: "waited on stdin; killed",
      },
    ]);
    expect(ran).toEqual([
      "deadline",
      "help",
      "stdout-json",
      "no-ansi",
      "usage-exit",
      "stdin-closed",
    ]);
  },
  DEADLINE_TEST_MS,
);

test("a --help that exits 1 or prints nothing fails help", async () => {
  for (const usage of [
    `if (argv[0] === "--help") { out("Usage: fake"); process.exit(1); }${CONFORMING_USAGE}`,
    `if (argv[0] === "--help") process.exit(0);${CONFORMING_USAGE}`,
  ]) {
    const { ran, failures } = await check('out("{}")', { usage });
    expect(ran).toContain("help");
    expect(failures).toEqual([expect.objectContaining({ check: "help", argv: ["--help"] })]);
  }
});

test("an unknown command or unknown flag that exits 1 fails usage-exit", async () => {
  const usage = `if (argv[0] === "--help") { out("Usage: fake"); process.exit(0); }
if (!["show", "make", "wipe"].includes(argv[0])) { fail("USAGE", 1); process.exit(); }`;
  const { ran, failures } = await check('out("{}")', { usage });
  expect(ran).toContain("usage-exit");
  expect(failures).toHaveLength(2);
  expect(failures).toEqual([
    expect.objectContaining({ check: "usage-exit", actual: "exit code 1" }),
    expect.objectContaining({ check: "usage-exit", actual: "exit code 1" }),
  ]);
});

const READS_STDIN = `
if (stdin === "pipe") {
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  appendFileSync(process.env.FAKE_LOG, JSON.stringify({ argv: [], stdin, pid: child.pid, cwd: "", env: {} }) + "\\n");
}
process.stdin.resume();
process.stdin.on("end", () => out("{}"));`;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test(
  "a binary that reads stdin to the end fails stdin-closed alone, and its process group is killed",
  async () => {
    const { ran, failures } = await check(READS_STDIN);
    expect(ran).toContain("stdin-closed");
    expect(failures.map((f) => [f.check, f.argv]).sort()).toEqual([
      ["stdin-closed", ["make", "--dry-run"]],
      ["stdin-closed", ["show", "a b"]],
      ["stdin-closed", ["wipe", "--dry-run"]],
    ]);
    const piped = (await calls()).filter((c) => c.stdin === "pipe");
    expect(piped).toHaveLength(6);
    expect(piped.filter((c) => isAlive(c.pid))).toEqual([]);
  },
  DEADLINE_TEST_MS,
);

test("a binary whose --schema is not agentcli-shaped gets only help and usage-exit", async () => {
  for (const schema of ["Usage: fake <command>", JSON.stringify({ commands: "none" })]) {
    const { ran, failures } = await check('out("{}")', { schema });
    expect(failures).toEqual([]);
    expect(ran).toEqual(["help", "usage-exit"]);
  }
});

test(
  "a binary that is not agentcli-shaped and hangs on --help fails help",
  async () => {
    const usage = `if (argv[0] === "--help") setInterval(() => {}, 1000);\nelse {${CONFORMING_USAGE}\n}`;
    const { ran, failures } = await check('out("{}")', { schema: "", usage });
    expect(ran).toEqual(["help", "usage-exit"]);
    expect(failures).toEqual([
      expect.objectContaining({ check: "help", argv: ["--help"], actual: "still running; killed" }),
    ]);
  },
  DEADLINE_TEST_MS,
);

test("an example ending in INTERNAL fails internal-error, naming the argv", async () => {
  const { failures } = await check('argv[0] === "show" ? fail("INTERNAL", 1) : out("{}")');
  expect(failures).toEqual([
    {
      check: "internal-error",
      argv: ["show", "a b"],
      expected: "no framework failure-class code",
      actual: "INTERNAL",
    },
  ]);
});

test("a failure with a code missing from --schema fails undeclared-code", async () => {
  const { failures } = await check(
    '({ show: () => fail("NOT_FOUND", 3), make: () => fail("GONE", 3), wipe: () => out("{}") })[argv[0]]()',
  );
  expect(failures.filter((f) => f.check === "undeclared-code")).toEqual([
    {
      check: "undeclared-code",
      argv: ["make", "--dry-run"],
      expected: "a code in the command's errors or the framework's codes in --schema",
      actual: "GONE",
    },
  ]);
});

test("a read example that crashes on a closed stdout fails pipe-closed", async () => {
  const { failures } = await check(
    'process.stdout.on("error", (error) => { throw error; }); out("{}")',
  );
  expect(failures).toEqual([
    expect.objectContaining({
      check: "pipe-closed",
      argv: ["show", "a b"],
      expected: "with stdout closed, no stack on stderr",
      actual: expect.stringContaining("EPIPE"),
    }),
    expect.objectContaining({
      check: "pipe-closed",
      argv: ["show", "a b"],
      expected: "with stdout closed, exit code 0, as with both pipes open",
      actual: "exit code 1",
    }),
  ]);
});
