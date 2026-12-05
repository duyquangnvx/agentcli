import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { availableParallelism, homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";

import { expect } from "vitest";
import { z } from "zod";

import { DEFAULT_LIMITS } from "../../src/testkit/limits.ts";
import {
  conform,
  CONFORMING_USAGE,
  check,
  exampleCalls,
  isRunning,
  killStrays,
  type Logged,
  PASSING,
  pidsIn,
  SCHEMA,
  SHORT_LIMITS,
  SPAWN_TEST_MS,
  test,
} from "./fake.ts";

const distinctArgvs = (calls: readonly Logged[]): string[][] =>
  [...new Set(calls.map((c) => JSON.stringify(c.argv)))]
    .toSorted()
    .map((argv) => z.array(z.string()).parse(JSON.parse(argv)));

const SETTLE_SLACK_MS = 2_000;
const LONG_GRACE = { ...SHORT_LIMITS, killGraceMs: 5_000 };
const FOLLOW_UP_CALL_MS = 500;

// These spawn calls that only end at the deadline, so they run side by side.
test.concurrent(
  "a call that never exits fails deadline, and stdin-closed for its stdin call, and no other check judges it",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
      'if (argv[0] === "show") { out("partial \\u001b[1m"); setInterval(() => {}, 1000); } else out("{}");',
      undefined,
      SHORT_LIMITS,
    );
    expect(failures).toEqual([
      {
        check: "deadline",
        argv: ["show", "a b"],
        expected: `exits within ${SHORT_LIMITS.callDeadlineMs} ms`,
        actual: "still running; killed",
      },
      {
        check: "stdin-closed",
        argv: ["show", "a b"],
        expected: `exits within ${SHORT_LIMITS.callDeadlineMs} ms with stdin an open pipe nobody writes`,
        actual: "still running; killed",
      },
    ]);
    expect(ran).toEqual(PASSING.filter((c) => c !== "pipe-closed"));
    expect((await exampleCalls(at)).filter((c) => c.argv[0] === "show")).toHaveLength(2);
  },
  SPAWN_TEST_MS,
);

const EXITS_WITH_STDOUT_HELD = `const { spawn } = await import("node:child_process");
spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "inherit", "ignore"] });
process.exit(0);`;

const HELD_OPEN = `exit code 0, but its stdout or stderr stayed open until the ${SHORT_LIMITS.callDeadlineMs} ms deadline; killed`;

for (const { cli, schema, failing, judging } of [
  {
    cli: "with --schema",
    schema: SCHEMA,
    failing: ["deadline", "stdin-closed"],
    judging: ["deadline", "output-limit", "schema", "stdin-closed"],
  },
  {
    cli: "without --schema",
    schema: "",
    failing: ["deadline"],
    judging: ["deadline", "output-limit"],
  },
]) {
  test.concurrent(
    `a CLI ${cli} killed without SIGTERM is reported the same way by every check that ran it`,
    async ({ at }) => {
      const { ran, failures } = await check(
        at,
        EXITS_WITH_STDOUT_HELD,
        { schema, usage: "" },
        SHORT_LIMITS,
      );
      expect(failures.length).toBeGreaterThan(failing.length);
      expect([...new Set(failures.map((f) => f.actual))]).toEqual([HELD_OPEN]);
      expect([...new Set(failures.map((f) => f.check))].toSorted()).toEqual(failing);
      expect(ran).toEqual(judging);
    },
    SPAWN_TEST_MS,
  );
}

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
    const { failures } = await check(at, body, undefined, SHORT_LIMITS);
    const grandchildren = await pidsIn(pids);
    try {
      expect(failures.map((f) => f.check)).toEqual(["deadline"]);
      expect(Date.now() - started).toBeGreaterThanOrEqual(
        SHORT_LIMITS.callDeadlineMs + SHORT_LIMITS.killGraceMs,
      );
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
    const { failures } = await check(at, body, undefined, LONG_GRACE);
    const took = Date.now() - started;
    const grandchildren = await pidsIn(pids);
    try {
      expect(failures.map((f) => f.check)).toEqual(["deadline"]);
      expect(took).toBeLessThan(
        LONG_GRACE.callDeadlineMs + LONG_GRACE.killGraceMs - SETTLE_SLACK_MS,
      );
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
    const { ran, failures } = await check(at, 'out("{}")', { hangOnSchema: true }, SHORT_LIMITS);
    expect(failures).toEqual([
      {
        check: "deadline",
        argv: ["--schema"],
        expected: `exits within ${SHORT_LIMITS.callDeadlineMs} ms`,
        actual: "still running; killed",
      },
    ]);
    expect(ran).toEqual(["deadline", "output-limit", "help", "usage-exit"]);
  },
  SPAWN_TEST_MS,
);

test.concurrent(
  "a binary that is not agentcli-shaped and hangs on --help fails deadline, as an agentcli-shaped one does",
  async ({ at }) => {
    const usage = `if (argv[0] === "--help") setInterval(() => {}, 1000);\nelse {${CONFORMING_USAGE}\n}`;
    const { ran, failures } = await check(at, 'out("{}")', { schema: "", usage });
    expect(ran).toEqual(["deadline", "output-limit", "usage-exit"]);
    expect(failures).toEqual([
      expect.objectContaining({
        check: "deadline",
        argv: ["--help"],
        actual: "still running; killed",
      }),
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "a binary that conforms has no failures, after one --schema call, and its temporary folder is gone once the check ends",
  async ({ at }) => {
    const { ran, failures } = await check(at, 'out("{}")');
    expect(failures).toEqual([]);
    expect(ran).toEqual(PASSING);
    const calls = await at.calls();
    expect(calls[0]?.argv).toEqual(["--schema"]);
    expect(calls.filter((c) => c.argv[0] === "--schema")).toHaveLength(1);
    expect(distinctArgvs(await exampleCalls(at))).toEqual([
      ["make", "--dry-run"],
      ["show", "a b"],
      ["wipe", "--dry-run", "x"],
      ["wipe", "x"],
    ]);
    await expect(stat(calls[0]?.env.HOME ?? "")).rejects.toThrow(/ENOENT/);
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
  "a call, --schema included, sees only PATH, HOME, XDG_CONFIG_HOME, NO_UPDATE_NOTIFIER, AGENTCLI_OUTPUT_DIR, AGENTCLI_READY_SOCKET and the caller's env, and destructive-guard's not even that",
  async ({ at }) => {
    await withParentEnv({ TESTKIT_LEAK: "secret" }, async () =>
      conform({ command: await at.fake('out("{}")'), env: { MINE: "1" } }),
    );
    const calls = await at.calls();
    expect(calls.map((c) => c.argv[0])).toContain("--schema");
    for (const { argv, env } of calls) {
      const guard = argv.join(" ") === "wipe x";
      expect(
        Object.keys(env)
          .filter((key) => !NODE_ADDED.has(key))
          .toSorted(),
      ).toEqual([
        "AGENTCLI_OUTPUT_DIR",
        "AGENTCLI_READY_SOCKET",
        "HOME",
        ...(guard ? [] : ["MINE"]),
        "NO_UPDATE_NOTIFIER",
        "PATH",
        "XDG_CONFIG_HOME",
      ]);
      expect(isAbsolute(env.AGENTCLI_READY_SOCKET ?? "")).toBe(true);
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
      const leaked = await conform({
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
    await conform({ command: await at.fake('out("{}")'), cwd: own });
    const withCwd = (await at.calls()).slice(calls.length);
    expect(withCwd.filter((c) => c.argv.join(" ") !== "wipe x").map((c) => c.cwd)).toEqual(
      Array(calls.length - 1).fill(own),
    );
  },
  2 * SPAWN_TEST_MS,
);

test(
  "a read example is spawned once for the output checks, once with stdin open and once per closed pipe, and the output checks judge it once",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
      'if (argv[0] === "show") { out("x"); out("\\u001b[1m"); } else { out("{}") }',
    );
    const shows = (await exampleCalls(at)).filter((c) => c.argv[0] === "show");
    expect(shows.map((c) => c.stdin).toSorted()).toEqual(["eof", "eof", "eof", "pipe"]);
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
      expect((await conform({ command })).failures).toEqual([]);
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
    expect(Date.now() - started).toBeLessThan(DEFAULT_LIMITS.callDeadlineMs);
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

test("by default, as many calls run at once as the machine has cores", () => {
  expect(DEFAULT_LIMITS.maxParallelCalls).toBe(availableParallelism());
});

test(
  "no more calls run at once than the limit allows",
  async ({ at }) => {
    const cap = 2;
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
    const { failures } = await check(
      at,
      body,
      { schema: { ...SCHEMA, commands } },
      { maxParallelCalls: cap },
    );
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
  "the calls that follow an example's own call run beside one another",
  async ({ at }) => {
    const spans = join(at.dir, "spans");
    const body = `const start = Date.now();
await new Promise((resolve) => setTimeout(resolve, ${FOLLOW_UP_CALL_MS}));
appendFileSync(${JSON.stringify(spans)}, JSON.stringify([start, Date.now()]) + "\\n");
out("{}");`;
    const show = SCHEMA.commands.filter((c) => c.command === "show");
    const { failures } = await check(at, body, { schema: { ...SCHEMA, commands: show } });
    expect(failures).toEqual([]);
    const [, , stdoutClosed, stderrClosed] = (await readFile(spans, "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => z.tuple([z.number(), z.number()]).parse(JSON.parse(line)))
      .toSorted(([a], [b]) => a - b);
    expect(stderrClosed?.[0]).toBeLessThan(stdoutClosed?.[1] ?? 0);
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
  "a binary whose --schema is not agentcli-shaped gets only help and usage-exit, beside deadline and output-limit",
  async ({ at }) => {
    const { ran, failures } = await check(at, 'out("{}")', { schema: "Usage: fake <command>" });
    expect(failures).toEqual([]);
    expect(ran).toEqual(["deadline", "output-limit", "help", "usage-exit"]);
    const calls = (await at.calls()).map((c) => c.argv);
    expect(calls.filter((argv) => argv[0] === "--schema")).toHaveLength(1);
    expect(calls.filter((argv) => argv[0] === "--help")).toHaveLength(1);
    expect(calls).toHaveLength(4);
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
    expect(ran).toEqual(["deadline", "output-limit", "usage-exit"]);
  },
  SPAWN_TEST_MS,
);

test(
  "a skip path missing from --schema rejects before any call but --schema, naming it",
  async ({ at }) => {
    await expect(
      conform({ command: await at.fake('out("{}")'), skip: ["make", "mkae"] }),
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

test(
  "a command's requires passes when its fields are strings or lists of strings, and fails schema otherwise",
  async ({ at }) => {
    const withRequires = (requires: unknown) => ({
      ...SCHEMA,
      commands: SCHEMA.commands.map((command) =>
        command.command === "show" ? { ...command, requires } : command,
      ),
    });
    const passing = await check(at, 'out("{}")', {
      schema: withRequires({ scope: ["read", "write"], mode: "write" }),
    });
    expect(passing.failures).toEqual([]);
    const failing = await check(at, 'out("{}")', { schema: withRequires({ scope: [1] }) });
    expect(failing.failures).toEqual([
      {
        check: "schema",
        argv: ["--schema"],
        expected: "show's requires as an object whose fields are strings or lists of strings",
        actual: '{"scope":[1]}',
      },
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "a --version without latest and upToDate fails version",
  async ({ at }) => {
    const { failures } = await check(at, 'out("{}")', {
      usage: `if (argv[0] === "--version") { out(JSON.stringify({ version: "1.0.0", docs: null, changelog: null })); process.exit(0); }${CONFORMING_USAGE}`,
    });
    expect(failures).toEqual([
      {
        check: "version",
        argv: ["--version"],
        expected:
          "exit code 0 and { version, docs, changelog, latest, upToDate } on stdout, with latest and upToDate both null or both set",
        actual:
          'exit code 0, stdout "{\\"version\\":\\"1.0.0\\",\\"docs\\":null,\\"changelog\\":null}\\n"',
      },
    ]);
  },
  SPAWN_TEST_MS,
);
