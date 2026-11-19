import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { availableParallelism, homedir } from "node:os";
import { basename, join } from "node:path";
import { expect } from "vitest";
import { z } from "zod";
import { checkConformance } from "../src/index.ts";
import {
  CONFORMING_USAGE,
  check,
  exampleCalls,
  isRunning,
  killStrays,
  type Logged,
  PASSING,
  pidsIn,
  SCHEMA,
  type Scratch,
  SPAWN_TEST_MS,
  test,
} from "./fake.ts";

const distinctArgvs = (calls: readonly Logged[]): string[][] =>
  [...new Set(calls.map((c) => JSON.stringify(c.argv)))]
    .sort()
    .map((argv) => z.array(z.string()).parse(JSON.parse(argv)));

const KILL_DEADLINE_MS = 10_000;
const KILL_GRACE_MS = 5_000;
const SETTLE_SLACK_MS = 2_000;

// These spawn calls that only end at the deadline, so they run side by side.
test.concurrent(
  "a call that never exits fails deadline, and stdin-closed for its stdin call, and no other check judges it",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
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
        actual: "still running; killed",
      },
    ]);
    expect(ran).toEqual(PASSING.filter((c) => c !== "pipe-closed"));
    expect((await exampleCalls(at)).filter((c) => c.argv[0] === "show")).toHaveLength(2);
  },
  SPAWN_TEST_MS,
);

test.concurrent(
  "a grandchild that ignores SIGTERM is killed after the grace, even when the child has exited",
  async ({ at }) => {
    const pids = join(at.dir, "grandchildren");
    const body = `if (argv[0] === "show" && stdin === "eof") {
  const { spawn } = await import("node:child_process");
  const grandchild = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { stdio: ["ignore", "inherit", "ignore"] });
  appendFileSync(${JSON.stringify(pids)}, grandchild.pid + "\\n");
  process.on("SIGTERM", () => process.exit(143));
  setInterval(() => {}, 1000);
} else out("{}");`;
    const started = Date.now();
    const { failures } = await check(at, body);
    const grandchildren = await pidsIn(pids);
    try {
      expect(failures.map((f) => f.check)).toEqual(["deadline"]);
      expect(Date.now() - started).toBeGreaterThanOrEqual(KILL_DEADLINE_MS + KILL_GRACE_MS);
      expect(grandchildren.filter(isRunning)).toEqual([]);
    } finally {
      killStrays(grandchildren);
    }
  },
  SPAWN_TEST_MS,
);

test.concurrent(
  "a killed call is settled once its group is gone, without waiting out the grace",
  async ({ at }) => {
    const pids = join(at.dir, "grandchildren");
    const body = `if (argv[0] === "show" && stdin === "eof") {
  const { spawn } = await import("node:child_process");
  const grandchild = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 300)); setInterval(() => {}, 1000);"], { stdio: "ignore" });
  appendFileSync(${JSON.stringify(pids)}, grandchild.pid + "\\n");
  process.on("SIGTERM", () => process.exit(143));
  setInterval(() => {}, 1000);
} else out("{}");`;
    const started = Date.now();
    const { failures } = await check(at, body);
    const took = Date.now() - started;
    const grandchildren = await pidsIn(pids);
    try {
      expect(failures.map((f) => f.check)).toEqual(["deadline"]);
      expect(took).toBeLessThan(KILL_DEADLINE_MS + KILL_GRACE_MS - SETTLE_SLACK_MS);
      expect(grandchildren.filter(isRunning)).toEqual([]);
    } finally {
      killStrays(grandchildren);
    }
  },
  SPAWN_TEST_MS,
);

test.concurrent(
  "a --schema that never ends fails deadline",
  async ({ at }) => {
    const { ran, failures } = await check(at, 'out("{}")', { hangOnSchema: true });
    expect(failures).toEqual([
      {
        check: "deadline",
        argv: ["--schema"],
        expected: "exits within 10000 ms",
        actual: "still running; killed",
      },
    ]);
    expect(ran).toEqual(["deadline", "output-limit", "help", "usage-exit"]);
  },
  SPAWN_TEST_MS,
);

test.concurrent(
  "a binary that is not agentcli-shaped and hangs on --help fails help",
  async ({ at }) => {
    const usage = `if (argv[0] === "--help") setInterval(() => {}, 1000);\nelse {${CONFORMING_USAGE}\n}`;
    const { ran, failures } = await check(at, 'out("{}")', { schema: "", usage });
    expect(ran).toEqual(["help", "usage-exit"]);
    expect(failures).toEqual([
      expect.objectContaining({ check: "help", argv: ["--help"], actual: "still running; killed" }),
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "a binary that conforms has no failures",
  async ({ at }) => {
    const { ran, failures } = await check(at, 'out("{}")');
    expect(failures).toEqual([]);
    expect(ran).toEqual(PASSING);
  },
  SPAWN_TEST_MS,
);

test(
  "--schema runs once, then write examples only with --dry-run, and destructive ones with --dry-run and once more with no flag added",
  async ({ at }) => {
    await check(at, 'out("{}")');
    const calls = await at.calls();
    expect(calls[0]?.argv).toEqual(["--schema"]);
    expect(calls.filter((c) => c.argv[0] === "--schema")).toHaveLength(1);
    expect(distinctArgvs(await exampleCalls(at))).toEqual([
      ["make", "--dry-run"],
      ["show", "a b"],
      ["wipe", "--dry-run", "x"],
      ["wipe", "x"],
    ]);
  },
  SPAWN_TEST_MS,
);

// macOS adds this to every process's environment.
const NODE_ADDED = new Set(["__CF_USER_TEXT_ENCODING"]);

const withParentEnv = async (vars: Record<string, string>, body: () => Promise<unknown>) => {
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
};

test(
  "a call, --schema included, sees only PATH, HOME, XDG_CONFIG_HOME and the caller's env, and destructive-guard's not even that",
  async ({ at }) => {
    await withParentEnv({ TESTKIT_LEAK: "secret" }, async () =>
      checkConformance({ command: await at.fake('out("{}")'), env: { MINE: "1" } }),
    );
    const calls = await at.calls();
    expect(calls.map((c) => c.argv[0])).toContain("--schema");
    for (const { argv, env } of calls) {
      const guard = argv.join(" ") === "wipe x";
      expect(
        Object.keys(env)
          .filter((key) => !NODE_ADDED.has(key))
          .sort(),
      ).toEqual(
        guard ? ["HOME", "PATH", "XDG_CONFIG_HOME"] : ["HOME", "MINE", "PATH", "XDG_CONFIG_HOME"],
      );
      expect(env.HOME).not.toBe(homedir());
      expect(env.PATH).toBe(process.env.PATH);
    }
  },
  SPAWN_TEST_MS,
);

const LEAK_DETECTOR = `
const config = process.env.XDG_CONFIG_HOME ?? process.env.HOME + "/.config";
if (existsSync(config + "/fake/.env")) out("leaked");
out("{}");`;

test(
  "an env file under the caller's config folder never reaches a call",
  async ({ at }) => {
    const config = join(at.dir, "config");
    await mkdir(join(config, "fake"), { recursive: true });
    await writeFile(join(config, "fake", ".env"), "TOKEN=secret\n");
    await withParentEnv({ HOME: at.dir, XDG_CONFIG_HOME: config }, async () => {
      expect((await check(at, LEAK_DETECTOR)).failures).toEqual([]);
      const leaked = await checkConformance({
        command: await at.fake(LEAK_DETECTOR),
        env: { XDG_CONFIG_HOME: config },
      });
      expect(leaked.failures).not.toEqual([]);
    });
  },
  2 * SPAWN_TEST_MS,
);

test(
  "with no cwd, every call runs in the temporary folder, and with one, every call but destructive-guard's runs there",
  async ({ at }) => {
    await check(at, 'out("{}")');
    const calls = await at.calls();
    expect(calls.map((c) => c.argv[0])).toContain("--schema");
    for (const { cwd, env } of calls) {
      expect(basename(cwd)).toBe(basename(env.HOME ?? ""));
      expect(cwd).not.toBe(process.cwd());
    }
    const own = join(at.dir, "own");
    await mkdir(own);
    await checkConformance({ command: await at.fake('out("{}")'), cwd: own });
    const withCwd = (await at.calls()).slice(calls.length);
    expect(withCwd.filter((c) => c.argv.join(" ") !== "wipe x").map((c) => c.cwd)).toEqual(
      Array(calls.length - 1).fill(own),
    );
  },
  2 * SPAWN_TEST_MS,
);

test(
  "the temporary folder is gone once the check ends",
  async ({ at }) => {
    await check(at, 'out("{}")');
    const [first] = await at.calls();
    await expect(stat(first?.env.HOME ?? "")).rejects.toThrow(/ENOENT/);
  },
  SPAWN_TEST_MS,
);

test(
  "a read example is spawned once for the output checks, once with stdin open and once per closed pipe, and the output checks judge it once",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
      'if (argv[0] === "show") { out("x"); out("\\u001b[1m"); } else { out("{}") }',
    );
    const shows = (await exampleCalls(at)).filter((c) => c.argv[0] === "show");
    expect(shows.map((c) => c.stdin).sort()).toEqual(["eof", "eof", "eof", "pipe"]);
    expect(failures.map((f) => [f.check, f.argv])).toEqual([
      ["stdout-json", ["show", "a b"]],
      ["no-ansi", ["show", "a b"]],
    ]);
    expect(ran).toEqual(PASSING);
  },
  SPAWN_TEST_MS,
);

test(
  "a grandchild left behind by a call that ended is killed with its process group",
  async ({ at }) => {
    const pids = join(at.dir, "grandchildren");
    const body = `if (argv[0] === "show") {
  const { spawn } = await import("node:child_process");
  const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], { stdio: "ignore" });
  appendFileSync(${JSON.stringify(pids)}, grandchild.pid + "\\n");
  grandchild.unref();
}
out("{}");`;
    const { failures } = await check(at, body);
    const grandchildren = await pidsIn(pids);
    try {
      expect(failures).toEqual([]);
      expect(grandchildren.filter(isRunning)).toEqual([]);
    } finally {
      killStrays(grandchildren);
    }
  },
  SPAWN_TEST_MS,
);

test(
  "with no ps on PATH, a grandchild left behind by a call that ended is still killed",
  async ({ at }) => {
    const pids = join(at.dir, "grandchildren");
    const body = `if (argv[0] === "show") {
  const { spawn } = await import("node:child_process");
  const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], { stdio: "ignore" });
  appendFileSync(${JSON.stringify(pids)}, grandchild.pid + "\\n");
  grandchild.unref();
}
out("{}");`;
    const command = await at.fake(body);
    await withParentEnv({ PATH: at.dir }, async () => {
      expect((await checkConformance({ command })).failures).toEqual([]);
    });
    const grandchildren = await pidsIn(pids);
    try {
      expect(grandchildren.filter(isRunning)).toEqual([]);
    } finally {
      killStrays(grandchildren);
    }
  },
  SPAWN_TEST_MS,
);

const OUTPUT_LIMIT_BYTES = 4 * 1024 * 1024;

test(
  "a call that prints more than the output limit fails output-limit and is killed",
  async ({ at }) => {
    const started = Date.now();
    const { ran, failures } = await check(
      at,
      `if (argv[0] === "show") { process.stdout.write("x".repeat(${OUTPUT_LIMIT_BYTES + 1})); setInterval(() => {}, 1000); } else out("{}");`,
    );
    expect(Date.now() - started).toBeLessThan(KILL_DEADLINE_MS);
    expect(failures).toEqual([
      {
        check: "output-limit",
        argv: ["show", "a b"],
        expected: `at most ${OUTPUT_LIMIT_BYTES} bytes on stdout`,
        actual: `more than ${OUTPUT_LIMIT_BYTES} bytes on stdout; killed`,
      },
    ]);
    expect(ran).toEqual(PASSING.filter((c) => c !== "pipe-closed"));
    const [show] = (await exampleCalls(at)).filter((c) => c.argv[0] === "show");
    expect(isRunning(show?.pid ?? 0)).toBe(false);
  },
  SPAWN_TEST_MS,
);

test(
  "no more calls run at once than the machine has cores",
  async ({ at }) => {
    const cap = availableParallelism();
    const commands = Array.from({ length: cap + 3 }, (_, i) => ({
      command: `c${i}`,
      description: "Wait.",
      usage: `fake c${i}`,
      effect: "read",
      input: { type: "object" },
    }));
    const spans = join(at.dir, "spans");
    const body = `const start = Date.now();
await new Promise((resolve) => setTimeout(resolve, 300));
appendFileSync(${JSON.stringify(spans)}, JSON.stringify([start, Date.now()]) + "\\n");
out("{}");`;
    const { failures } = await check(at, body, { schema: { ...SCHEMA, commands } });
    expect(failures).toEqual([]);
    const ranges = (await readFile(spans, "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => z.tuple([z.number(), z.number()]).parse(JSON.parse(line)));
    expect(ranges).toHaveLength(4 * (cap + 3));
    const overlap = Math.max(
      ...ranges.map(([start]) => ranges.filter(([s, e]) => s <= start && start < e).length),
    );
    expect(overlap).toBeLessThanOrEqual(cap);
  },
  SPAWN_TEST_MS,
);

test(
  "an example whose argv does not start with its command's path fails schema and is never run",
  async ({ at }) => {
    const schema = {
      ...SCHEMA,
      commands: SCHEMA.commands.map((command) =>
        command.command === "show"
          ? { ...command, examples: [{ line: "fake show 'a b'", argv: ["make"] }] }
          : command,
      ),
    };
    const { ran, failures } = await checkConformance({
      command: await at.fake('out("{}")', { schema }),
      skip: ["make"],
    });
    expect(failures).toEqual([
      {
        check: "schema",
        argv: ["make"],
        expected: "an example of show whose argv runs show",
        actual: "fake show 'a b', whose argv runs make",
      },
    ]);
    expect(ran).toContain("schema");
    expect((await at.calls()).filter((c) => c.argv[0] === "make")).toEqual([]);
  },
  SPAWN_TEST_MS,
);

test(
  "an example whose argv runs a longer command fails schema and is never run, even when that command is skipped",
  async ({ at }) => {
    const schema = {
      ...SCHEMA,
      commands: [
        {
          command: "item",
          description: "Show an item.",
          usage: "fake item <name>",
          effect: "read",
          input: { type: "object" },
          examples: [{ line: "fake item delete", argv: ["item", "delete"] }],
        },
        {
          command: "item delete",
          description: "Delete an item.",
          usage: "fake item delete",
          effect: "write",
          input: { type: "object" },
        },
      ],
    };
    const { failures } = await checkConformance({
      command: await at.fake('out("{}")', { schema }),
      skip: ["item delete"],
    });
    expect(failures).toEqual([
      {
        check: "schema",
        argv: ["item", "delete"],
        expected: "an example of item whose argv runs item",
        actual: "fake item delete, whose argv runs item delete",
      },
    ]);
    expect((await at.calls()).filter((c) => c.argv[0] === "item")).toEqual([]);
  },
  SPAWN_TEST_MS,
);

test(
  "a call that cannot be spawned rejects only after every other call has ended",
  async ({ at }) => {
    const ends = join(at.dir, "ends");
    const schema = {
      ...SCHEMA,
      commands: SCHEMA.commands.map((command) =>
        command.command === "show"
          ? { ...command, examples: [{ line: "fake show a", argv: ["show", "a\u0000b"] }] }
          : command,
      ),
    };
    const body = `if (argv[0] === "make") {
  await new Promise((resolve) => setTimeout(resolve, 1000));
  appendFileSync(${JSON.stringify(ends)}, JSON.stringify(existsSync(process.cwd())) + "\\n");
}
out("{}");`;
    await expect(check(at, body, { schema })).rejects.toThrow(/Cannot run/);
    expect(await readFile(ends, "utf8")).toBe("true\ntrue\n");
  },
  SPAWN_TEST_MS,
);

test(
  "a --help that exits 1 or prints nothing fails help",
  async ({ at }) => {
    for (const usage of [
      `if (argv[0] === "--help") { out("Usage: fake"); process.exit(1); }${CONFORMING_USAGE}`,
      `if (argv[0] === "--help") process.exit(0);${CONFORMING_USAGE}`,
    ]) {
      const { ran, failures } = await check(at, 'out("{}")', { usage });
      expect(ran).toContain("help");
      expect(failures).toEqual([expect.objectContaining({ check: "help", argv: ["--help"] })]);
    }
  },
  2 * SPAWN_TEST_MS,
);

test(
  "a binary whose --schema is not agentcli-shaped gets only help and usage-exit",
  async ({ at }) => {
    for (const schema of ["Usage: fake <command>", JSON.stringify({ commands: "none" })]) {
      const { ran, failures } = await check(at, 'out("{}")', { schema });
      expect(failures).toEqual([]);
      expect(ran).toEqual(["help", "usage-exit"]);
    }
    const calls = (await at.calls()).map((c) => c.argv);
    expect(calls.filter((argv) => argv[0] === "--schema")).toHaveLength(2);
    expect(calls.filter((argv) => argv[0] === "--help")).toHaveLength(2);
    expect(calls).toHaveLength(8);
    const usage = await check(at, 'out("{}")', {
      schema: "",
      usage: `if (argv[0] === "--help") { out("Usage: fake"); process.exit(0); }\nfail("USAGE", 1);`,
    });
    expect(usage.failures.map((f) => [f.check, f.actual])).toEqual([
      ["usage-exit", "exit code 1"],
      ["usage-exit", "exit code 1"],
    ]);
  },
  2 * SPAWN_TEST_MS,
);

test(
  "a --help past the output limit on a binary that is not agentcli-shaped fails output-limit",
  async ({ at }) => {
    const usage = `if (argv[0] === "--help") { process.stdout.write("x".repeat(${OUTPUT_LIMIT_BYTES + 1})); setInterval(() => {}, 1000); }
else {${CONFORMING_USAGE}
}`;
    const { ran, failures } = await check(at, 'out("{}")', { schema: "", usage });
    expect(failures).toEqual([
      {
        check: "output-limit",
        argv: ["--help"],
        expected: `at most ${OUTPUT_LIMIT_BYTES} bytes on stdout`,
        actual: `more than ${OUTPUT_LIMIT_BYTES} bytes on stdout; killed`,
      },
    ]);
    expect(ran).toEqual(["output-limit", "usage-exit"]);
  },
  SPAWN_TEST_MS,
);

const errorLineFailures = async (at: Scratch, body: string) =>
  (await check(at, body)).failures.filter((f) => f.check === "error-line");

test(
  "a failure with text on stdout fails error-line",
  async ({ at }) => {
    expect(await errorLineFailures(at, 'out("oops"); fail("NOT_FOUND", 3)')).toContainEqual({
      check: "error-line",
      argv: ["show", "a b"],
      expected: "nothing on stdout after a failure",
      actual: "oops\n",
    });
  },
  SPAWN_TEST_MS,
);

test(
  "a failure whose last stderr line is not an Error Line fails error-line",
  async ({ at }) => {
    expect(
      await errorLineFailures(at, 'fail("NOT_FOUND", 3); err("at main (cli.js:1:1)")'),
    ).toContainEqual({
      check: "error-line",
      argv: ["show", "a b"],
      expected: "an Error Line as the last line of stderr",
      actual: "at main (cli.js:1:1)",
    });
    expect(await errorLineFailures(at, "process.exitCode = 1")).toHaveLength(3);
  },
  2 * SPAWN_TEST_MS,
);

const lineOf = (body: object) => JSON.stringify(JSON.stringify(body));

test(
  "a blank line or a lone CR after the Error Line, a key beside error, or a mistyped field fails error-line",
  async ({ at }) => {
    const error = { code: "NOT_FOUND", message: "Failed.", retryable: false };
    for (const body of [
      'fail("NOT_FOUND", 3); err("")',
      `process.stderr.write(${lineOf({ error })} + "\\r"); process.exitCode = 3`,
      `err(${lineOf({ error, next: { command: "fake show b" } })}); process.exitCode = 3`,
      `err(${lineOf({ error: { ...error, hint: 1 } })}); process.exitCode = 3`,
      `err(${lineOf({ error: { ...error, retryable: "no" } })}); process.exitCode = 3`,
    ]) {
      expect(await errorLineFailures(at, body)).toContainEqual(
        expect.objectContaining({
          argv: ["show", "a b"],
          expected: "an Error Line as the last line of stderr",
        }),
      );
    }
  },
  5 * SPAWN_TEST_MS,
);

test(
  "an Error Line ending in CRLF, with a hint and details, passes error-line",
  async ({ at }) => {
    const line = JSON.stringify({
      error: {
        code: "NOT_FOUND",
        message: "Gone.",
        hint: "Look.",
        details: { id: 1 },
        retryable: false,
      },
    });
    expect(
      await errorLineFailures(
        at,
        `process.stderr.write(${JSON.stringify(`${line}\r\n`)}); process.exitCode = 3`,
      ),
    ).toEqual([]);
  },
  SPAWN_TEST_MS,
);

test(
  "a failure whose exit code is not its code's Exit Class fails error-line",
  async ({ at }) => {
    expect(await errorLineFailures(at, 'fail("NOT_FOUND", 1)')).toEqual([
      {
        check: "error-line",
        argv: ["show", "a b"],
        expected: "exit code 3, the Exit Class of its code",
        actual: "exit code 1",
      },
    ]);
    expect(await errorLineFailures(at, 'fail("INTERNAL", 2)')).toHaveLength(3);
    expect(
      await errorLineFailures(
        at,
        'fail(argv[0] === "show" ? "NOT_FOUND" : "INTERNAL", argv[0] === "show" ? 3 : 1)',
      ),
    ).toEqual([]);
  },
  3 * SPAWN_TEST_MS,
);

test(
  "an ANSI escape, ESC or C1 CSI, on stdout or stderr fails no-ansi",
  async ({ at }) => {
    for (const body of [
      'out("\\u001b[32m{}\\u001b[0m")',
      'err("\\u001b[2Kworking"); out("{}")',
      'out("\\u009b32m{}")',
    ]) {
      const { failures } = await check(at, body);
      expect(failures.filter((f) => f.check === "no-ansi")).toHaveLength(3);
    }
  },
  3 * SPAWN_TEST_MS,
);

test(
  "two JSON values or a log line on stdout fail stdout-json, naming the argv",
  async ({ at }) => {
    for (const body of ['out("1"); out("2")', 'out("loading..."); out("{}")']) {
      const { failures } = await check(at, body);
      expect(failures).toContainEqual(
        expect.objectContaining({ check: "stdout-json", argv: ["show", "a b"] }),
      );
    }
  },
  2 * SPAWN_TEST_MS,
);

test(
  "a command in skip gets no call",
  async ({ at }) => {
    const { failures } = await checkConformance({
      command: await at.fake('if (argv[0] === "make") out("not json"); else out("{}")'),
      skip: ["make"],
    });
    expect(failures).toEqual([]);
    expect(distinctArgvs(await exampleCalls(at)).map((argv) => argv[0])).toEqual([
      "show",
      "wipe",
      "wipe",
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "a skip path missing from --schema rejects before any call but --schema, naming it",
  async ({ at }) => {
    await expect(
      checkConformance({ command: await at.fake('out("{}")'), skip: ["make", "mkae"] }),
    ).rejects.toThrow('skip names "mkae", which is not a command in --schema');
    expect((await at.calls()).map((c) => c.argv)).toEqual([["--schema"]]);
  },
  SPAWN_TEST_MS,
);

test("on a platform other than POSIX, checkConformance rejects before any call", async ({ at }) => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  try {
    await expect(check(at, 'out("{}")')).rejects.toThrow(
      "checkConformance needs POSIX process groups and signals, which win32 lacks.",
    );
  } finally {
    if (platform) Object.defineProperty(process, "platform", platform);
  }
  expect(await at.calls()).toEqual([]);
});

const BARE_SCHEMA = {
  ...SCHEMA,
  errors: { ...SCHEMA.errors, INVALID_INPUT: { exitCode: 2, description: "Bad input." } },
  commands: [
    {
      command: "ping",
      description: "Ping.",
      usage: "fake ping",
      effect: "read",
      input: { type: "object" },
    },
    {
      command: "tidy",
      description: "Tidy.",
      usage: "fake tidy",
      effect: "write",
      input: { type: "object" },
    },
  ],
};

test(
  "a command without examples gets one bare call, --dry-run for a write, judged by every output check",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
      'if (argv[0] === "ping") out("pong \\u001b[1m"); else out("{}")',
      { schema: BARE_SCHEMA },
    );
    const judged = (await at.calls()).filter((c) => ["ping", "tidy"].includes(c.argv[0] ?? ""));
    expect(distinctArgvs(judged)).toEqual([["ping"], ["tidy", "--dry-run"]]);
    expect(failures.map((f) => [f.check, f.argv])).toEqual([
      ["stdout-json", ["ping"]],
      ["no-ansi", ["ping"]],
    ]);
    expect(ran).toEqual(PASSING.filter((c) => c !== "destructive-guard"));
  },
  SPAWN_TEST_MS,
);

test(
  "a bare call that fails for missing required input passes, since that failure follows the contract",
  async ({ at }) => {
    const { ran, failures } = await check(at, 'fail("INVALID_INPUT", 2)', {
      schema: BARE_SCHEMA,
    });
    expect(failures).toEqual([]);
    expect(ran).toContain("error-line");
  },
  SPAWN_TEST_MS,
);
