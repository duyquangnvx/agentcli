import { spawnSync } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { checkConformance } from "../src/index.ts";
import {
  CONFORMING_USAGE,
  type FakeOptions,
  type Logged,
  SCHEMA,
  type Scratch,
  scratch,
} from "./fake.ts";

const TWO_RUNS_MS = 20_000;

let at: Scratch;
beforeEach(async () => {
  at = await scratch();
});
afterEach(async () => {
  await at.remove();
});

const check = async (body: string, options?: FakeOptions) =>
  checkConformance({ command: await at.fake(body, options) });

test("a binary that conforms has no failures", async () => {
  const { ran, failures } = await check('out("{}")');
  expect(failures).toEqual([]);
  expect(ran).toEqual(["deadline", "help", "stdout-json", "no-ansi"]);
});

const EXAMPLE_COMMANDS = new Set(SCHEMA.commands.map((c) => c.command));

const exampleCalls = async (): Promise<Logged[]> =>
  (await at.calls()).filter((c) => EXAMPLE_COMMANDS.has(c.argv[0] ?? ""));

test("write and destructive examples run only with --dry-run", async () => {
  await check('out("{}")');
  expect((await exampleCalls()).map((c) => c.argv).sort()).toEqual([
    ["make", "--dry-run"],
    ["show", "a b"],
    ["wipe", "x", "--dry-run"],
  ]);
});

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

test("a call sees only PATH, HOME, XDG_CONFIG_HOME and the caller's env", async () => {
  await withParentEnv({ TESTKIT_LEAK: "secret" }, async () =>
    checkConformance({ command: await at.fake('out("{}")'), env: { MINE: "1" } }),
  );
  const calls = await at.calls();
  expect(calls.length).toBeGreaterThan(0);
  for (const { env } of calls) {
    expect(
      Object.keys(env)
        .filter((key) => !NODE_ADDED.has(key))
        .sort(),
    ).toEqual(["HOME", "MINE", "PATH", "XDG_CONFIG_HOME"]);
    expect(env.HOME).not.toBe(homedir());
    expect(env.PATH).toBe(process.env.PATH);
  }
});

const LEAK_DETECTOR = `
const config = process.env.XDG_CONFIG_HOME ?? process.env.HOME + "/.config";
if (existsSync(config + "/fake/.env")) out("leaked");
out("{}");`;

test(
  "an env file under the caller's config folder never reaches a call",
  async () => {
    const config = join(at.dir, "config");
    await mkdir(join(config, "fake"), { recursive: true });
    await writeFile(join(config, "fake", ".env"), "TOKEN=secret\n");
    await withParentEnv({ HOME: at.dir, XDG_CONFIG_HOME: config }, async () => {
      expect((await check(LEAK_DETECTOR)).failures).toEqual([]);
      const leaked = await checkConformance({
        command: await at.fake(LEAK_DETECTOR),
        env: { XDG_CONFIG_HOME: config },
      });
      expect(leaked.failures).not.toEqual([]);
    });
  },
  TWO_RUNS_MS,
);

test(
  "with no cwd, every call runs in the temporary folder, and with one, there",
  async () => {
    await check('out("{}")');
    const calls = await at.calls();
    expect(calls.length).toBeGreaterThan(0);
    for (const { cwd, env } of calls) {
      expect(basename(cwd)).toBe(basename(env.HOME ?? ""));
      expect(cwd).not.toBe(process.cwd());
    }
    const own = join(at.dir, "own");
    await mkdir(own);
    await checkConformance({ command: await at.fake('out("{}")'), cwd: own });
    expect((await at.calls()).slice(calls.length).map((c) => c.cwd)).toEqual(
      Array(calls.length).fill(own),
    );
  },
  TWO_RUNS_MS,
);

test("the temporary folder is gone once the check ends", async () => {
  await check('out("{}")');
  const [first] = await at.calls();
  await expect(stat(first?.env.HOME ?? "")).rejects.toThrow(/ENOENT/);
});

test("each example is spawned once for the output checks and judged by each", async () => {
  const { ran, failures } = await check(
    'if (argv[0] === "show") { out("x"); out("\\u001b[1m"); } else { out("{}") }',
  );
  expect((await exampleCalls()).filter((c) => c.argv[0] === "show")).toHaveLength(1);
  expect(failures.map((f) => [f.check, f.argv])).toEqual([
    ["stdout-json", ["show", "a b"]],
    ["no-ansi", ["show", "a b"]],
  ]);
  expect(ran).toEqual(["deadline", "help", "stdout-json", "no-ansi"]);
});

const DEADLINE_TEST_MS = 30_000;

test(
  "a call that never exits is killed and fails deadline, and no other check judges it",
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
    ]);
    expect(ran).toEqual(["deadline", "help", "stdout-json", "no-ansi"]);
  },
  DEADLINE_TEST_MS,
);

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
  return !isZombie(pid);
};

const ZOMBIE_STATE = "Z";

// A zombie answers signal 0 until its parent reaps it, which a container's PID 1 may never do.
const isZombie = (pid: number): boolean =>
  spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" })
    .stdout.trim()
    .startsWith(ZOMBIE_STATE);

let strays: number[] = [];
afterEach(() => {
  for (const pid of strays.filter(isRunning)) process.kill(pid, "SIGKILL");
  strays = [];
});

const grandchildPids = async (file: string): Promise<number[]> =>
  (await readFile(file, "utf8")).trimEnd().split("\n").map(Number);

test(
  "a grandchild that ignores SIGTERM is killed after the grace, even when the child has exited",
  async () => {
    const pids = join(at.dir, "grandchildren");
    const body = `if (argv[0] === "show") {
  const { spawn } = await import("node:child_process");
  const grandchild = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { stdio: ["ignore", "inherit", "ignore"] });
  appendFileSync(${JSON.stringify(pids)}, grandchild.pid + "\\n");
  process.on("SIGTERM", () => process.exit(143));
  setInterval(() => {}, 1000);
} else out("{}");`;
    const started = Date.now();
    const { failures } = await check(body);
    const grandchildren = await grandchildPids(pids);
    strays = grandchildren;
    expect(failures.map((f) => f.check)).toEqual(["deadline"]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(15_000);
    expect(grandchildren.filter(isRunning)).toEqual([]);
  },
  DEADLINE_TEST_MS,
);

test("a grandchild left behind by a call that ended is killed with its process group", async () => {
  const pids = join(at.dir, "grandchildren");
  const body = `if (argv[0] === "show") {
  const { spawn } = await import("node:child_process");
  const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], { stdio: "ignore" });
  appendFileSync(${JSON.stringify(pids)}, grandchild.pid + "\\n");
  grandchild.unref();
}
out("{}");`;
  const { failures } = await check(body);
  const grandchildren = await grandchildPids(pids);
  strays = grandchildren;
  expect(failures).toEqual([]);
  expect(grandchildren.filter(isRunning)).toEqual([]);
});

test(
  "a --help that exits 1 or prints nothing fails help",
  async () => {
    for (const usage of [
      `if (argv[0] === "--help") { out("Usage: fake"); process.exit(1); }${CONFORMING_USAGE}`,
      `if (argv[0] === "--help") process.exit(0);${CONFORMING_USAGE}`,
    ]) {
      const { ran, failures } = await check('out("{}")', { usage });
      expect(ran).toContain("help");
      expect(failures).toEqual([expect.objectContaining({ check: "help", argv: ["--help"] })]);
    }
  },
  TWO_RUNS_MS,
);

test(
  "a binary whose --schema is not agentcli-shaped gets only the generic checks",
  async () => {
    for (const schema of ["Usage: fake <command>", JSON.stringify({ commands: "none" })]) {
      const { ran, failures } = await check('out("{}")', { schema });
      expect(failures).toEqual([]);
      expect(ran).toEqual(["help"]);
    }
    expect((await at.calls()).map((c) => c.argv)).toEqual([["--help"], ["--help"]]);
  },
  TWO_RUNS_MS,
);

test(
  "a binary that is not agentcli-shaped and hangs on --help fails help",
  async () => {
    const usage = `if (argv[0] === "--help") setInterval(() => {}, 1000);\nelse {${CONFORMING_USAGE}\n}`;
    const { ran, failures } = await check('out("{}")', { schema: "", usage });
    expect(ran).toEqual(["help"]);
    expect(failures).toEqual([
      expect.objectContaining({ check: "help", argv: ["--help"], actual: "still running; killed" }),
    ]);
  },
  DEADLINE_TEST_MS,
);

const errorLineFailures = async (body: string) =>
  (await check(body)).failures.filter((f) => f.check === "error-line");

test("a failure with text on stdout fails error-line", async () => {
  expect(await errorLineFailures('out("oops"); fail("NOT_FOUND", 3)')).toContainEqual({
    check: "error-line",
    argv: ["show", "a b"],
    expected: "nothing on stdout after a failure",
    actual: "oops\n",
  });
});

test(
  "a failure whose last stderr line is not an Error Line fails error-line",
  async () => {
    expect(
      await errorLineFailures('fail("NOT_FOUND", 3); err("at main (cli.js:1:1)")'),
    ).toContainEqual({
      check: "error-line",
      argv: ["show", "a b"],
      expected: "an Error Line as the last line of stderr",
      actual: "at main (cli.js:1:1)",
    });
    expect(await errorLineFailures("process.exitCode = 1")).toHaveLength(3);
  },
  TWO_RUNS_MS,
);

test(
  "a failure whose exit code is not its code's Exit Class fails error-line",
  async () => {
    expect(await errorLineFailures('fail("NOT_FOUND", 1)')).toEqual([
      {
        check: "error-line",
        argv: ["show", "a b"],
        expected: "exit code 3, the Exit Class of its code",
        actual: "exit code 1",
      },
    ]);
    expect(await errorLineFailures('fail("INTERNAL", 2)')).toHaveLength(3);
    expect(
      await errorLineFailures(
        'fail(argv[0] === "show" ? "NOT_FOUND" : "INTERNAL", argv[0] === "show" ? 3 : 1)',
      ),
    ).toEqual([]);
  },
  TWO_RUNS_MS,
);

test(
  "an ANSI escape on stdout or stderr fails no-ansi",
  async () => {
    for (const body of ['out("\\u001b[32m{}\\u001b[0m")', 'err("\\u001b[2Kworking"); out("{}")']) {
      const { failures } = await check(body);
      expect(failures.filter((f) => f.check === "no-ansi")).toHaveLength(3);
    }
  },
  TWO_RUNS_MS,
);

test(
  "two JSON values or a log line on stdout fail stdout-json, naming the argv",
  async () => {
    for (const body of ['out("1"); out("2")', 'out("loading..."); out("{}")']) {
      const { failures } = await check(body);
      expect(failures).toContainEqual(
        expect.objectContaining({ check: "stdout-json", argv: ["show", "a b"] }),
      );
    }
  },
  TWO_RUNS_MS,
);

test("a command in skip gets no call", async () => {
  const { failures } = await checkConformance({
    command: await at.fake('if (argv[0] === "make") out("not json"); else out("{}")'),
    skip: ["make"],
  });
  expect(failures).toEqual([]);
  expect((await exampleCalls()).map((c) => c.argv[0]).sort()).toEqual(["show", "wipe"]);
});

test("a skip path missing from --schema rejects before any call, naming it", async () => {
  await expect(
    checkConformance({ command: await at.fake('out("{}")'), skip: ["make", "mkae"] }),
  ).rejects.toThrow('skip names "mkae", which is not a command in --schema');
  expect(await at.calls()).toEqual([]);
});

test("on a platform other than POSIX, checkConformance rejects before any call", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  try {
    await expect(check('out("{}")')).rejects.toThrow(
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

test("a command without examples gets one bare call, --dry-run for a write, judged by every output check", async () => {
  const { ran, failures } = await check(
    'if (argv[0] === "ping") out("pong \\u001b[1m"); else out("{}")',
    { schema: BARE_SCHEMA },
  );
  expect((await at.calls()).map((c) => c.argv).filter((argv) => argv[0] !== "--help")).toEqual(
    expect.arrayContaining([["ping"], ["tidy", "--dry-run"]]),
  );
  expect((await at.calls()).filter((c) => c.argv[0] !== "--help")).toHaveLength(2);
  expect(failures.map((f) => [f.check, f.argv])).toEqual([
    ["stdout-json", ["ping"]],
    ["no-ansi", ["ping"]],
  ]);
  expect(ran).toEqual(["deadline", "help", "stdout-json", "no-ansi"]);
});

test("a bare call that fails for missing required input passes, since that failure follows the contract", async () => {
  const { ran, failures } = await check('fail("INVALID_INPUT", 2)', { schema: BARE_SCHEMA });
  expect(failures).toEqual([]);
  expect(ran).toContain("error-line");
});
