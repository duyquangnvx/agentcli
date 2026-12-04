import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test as base } from "vitest";
import { z } from "zod";

import { type ConformanceOptions, checkConformanceWithin } from "../../src/testkit/conformance.ts";
import { DEFAULT_LIMITS, type Limits } from "../../src/testkit/limits.ts";

export const SCHEMA = {
  name: "fake",
  version: "1.0.0",
  globalFlags: {},
  errors: {
    INTERNAL: { exitCode: 1, description: "Crashed." },
    CONFIRMATION_REQUIRED: { exitCode: 2, description: "No --confirm." },
  },
  commands: [
    {
      command: "show",
      description: "Show one.",
      usage: "fake show <name>",
      effect: "read",
      input: { type: "object" },
      errors: { NOT_FOUND: { exitCode: 3, description: "No such item." } },
      examples: [{ line: "fake show 'a b'", argv: ["show", "a b"] }],
    },
    {
      command: "make",
      description: "Make one.",
      usage: "fake make",
      effect: "write",
      input: { type: "object" },
      examples: [{ line: "fake make", argv: ["make"] }],
    },
    {
      command: "wipe",
      description: "Wipe one.",
      usage: "fake wipe <name>",
      effect: "destructive",
      target: "name",
      input: { type: "object" },
      examples: [{ line: "fake wipe x", argv: ["wipe", "x"] }],
    },
  ],
};

const UNGUARDED_USAGE = `
if (argv[0] === "--help") { out("Usage: fake <command>"); process.exit(0); }
if (argv[0] === "--version") {
  out(JSON.stringify({ version: "1.0.0", docs: null, changelog: null, latest: null, upToDate: null }));
  process.exit(0);
}
if (argv[0]?.startsWith("--") || !commands.includes(argv[0])) {
  fail("UNKNOWN_COMMAND", 2);
  process.exit();
}`;

const CONFIRMATION_GUARD = `
const flags = argv.includes("--") ? argv.slice(0, argv.indexOf("--")) : argv;
if (destructive.includes(argv[0]) && !flags.includes("--dry-run") && !flags.includes("--confirm")) {
  fail("CONFIRMATION_REQUIRED", 2);
  process.exit();
}`;

export const CONFORMING_USAGE = `${UNGUARDED_USAGE}${CONFIRMATION_GUARD}`;

export interface FakeOptions {
  /** What `--schema` prints: an object as JSON, a string verbatim. */
  readonly schema?: object | string;
  /** Runs before the body to answer `--help` and usage errors. */
  readonly usage?: string;
  /** Whether `--schema` never ends instead of printing the schema. */
  readonly hangOnSchema?: boolean;
  readonly signalsReady?: boolean;
}

const Logged = z.object({
  argv: z.array(z.string()),
  stdin: z.enum(["eof", "pipe"]),
  pid: z.number(),
  cwd: z.string(),
  env: z.record(z.string(), z.string()),
});
export type Logged = z.infer<typeof Logged>;

export const SPAWN_TEST_MS = 60_000;

export const KILLED_BY_SIGTERM =
  /^killed by SIGTERM after \d+ ms: the command's own process died from the signal; a wrapper in `command` must exec the CLI or forward signals to it$/;

export interface Scratch {
  readonly dir: string;
  /** A binary that answers `--schema`, logs every other call, then runs `body`. */
  fake(body: string, options?: FakeOptions): Promise<string[]>;
  /** Every call the fake logged, in the order they started. */
  calls(): Promise<Logged[]>;
  remove(): Promise<void>;
}

async function scratch(): Promise<Scratch> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "testkit-fake-")));
  const log = join(dir, "calls.ndjson");
  return {
    dir,
    async fake(
      body,
      { schema = SCHEMA, usage = CONFORMING_USAGE, hangOnSchema = false, signalsReady = true } = {},
    ) {
      const file = join(dir, "fake.mjs");
      const schemaText = typeof schema === "string" ? schema : JSON.stringify(schema);
      const onSchema = hangOnSchema
        ? "setInterval(() => {}, 1000);"
        : `process.stdout.write(${JSON.stringify(schemaText)}); process.exit(0);`;
      await writeFile(
        file,
        `import { appendFileSync, existsSync, fstatSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
const argv = process.argv.slice(2);
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error) => { if (error.code !== "EPIPE") throw error; });
}
const LOG = ${JSON.stringify(log)};
const stdin = fstatSync(0).isCharacterDevice() ? "eof" : "pipe";
appendFileSync(LOG, JSON.stringify({ argv, stdin, pid: process.pid, cwd: process.cwd(), env: process.env }) + "\\n");
if (argv[0] === "--schema") {
  ${onSchema}
} else {
const published = (() => {
  try {
    const listed = JSON.parse(${JSON.stringify(schemaText)}).commands;
    return Array.isArray(listed) ? listed : [];
  } catch {
    return [];
  }
})();
const commands = published.map((c) => c.command);
const destructive = published.filter((c) => c.effect === "destructive").map((c) => c.command);
const out = (text) => process.stdout.write(text + "\\n");
const err = (text) => process.stderr.write(text + "\\n");
const fail = (code, exitCode) => {
  err(JSON.stringify({ error: { code, message: "Failed.", retryable: false } }));
  process.exitCode = exitCode;
};
const send = (payload, then = () => {}) => {
  const path = process.env.AGENTCLI_READY_SOCKET;
  if (path === undefined) then();
  else createConnection(path).end(payload, then);
};
const ready = () => send("\\n");
${usage}
${signalsReady ? "ready();" : ""}
${body}
}
`,
      );
      return [process.execPath, file];
    },
    async calls() {
      const text = await readFile(log, "utf8").catch((error: unknown) => {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return "";
        throw error;
      });
      return text
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => Logged.parse(JSON.parse(line)));
    },
    remove: () => rm(dir, { recursive: true, force: true }),
  };
}

const testWithScratch = base.extend<{ at: Scratch }>({
  // oxlint-disable-next-line eslint/no-empty-pattern -- vitest reads a fixture's dependencies from this destructuring.
  at: async ({}, use) => {
    const at = await scratch();
    try {
      await use(at);
    } finally {
      killGroups((await at.calls()).map((c) => c.pid));
      await at.remove();
    }
  },
});

// oxlint-disable-next-line vitest/no-disabled-tests -- checkConformance rejects win32, as docs/reference/testkit.md states.
export const test = testWithScratch.skipIf(process.platform === "win32");

export const PASSING = [
  "deadline",
  "output-limit",
  "schema",
  "help",
  "version",
  "stdout-json",
  "stdout-binary",
  "content-in-data",
  "no-ansi",
  "usage-exit",
  "stdin-closed",
  "pipe-closed",
  "destructive-guard",
];

const MAX_PARALLEL_CALLS = 4;

export const SHORT_LIMITS = {
  callDeadlineMs: 3_000,
  jobWaitMs: 6_000,
  killGraceMs: 1_000,
} as const satisfies Partial<Limits>;

export const conform = (options: ConformanceOptions, limits: Partial<Limits> = {}) =>
  checkConformanceWithin(options, {
    ...DEFAULT_LIMITS,
    maxParallelCalls: MAX_PARALLEL_CALLS,
    ...limits,
  });

export const check = async (
  at: Scratch,
  body: string,
  options?: FakeOptions,
  limits: Partial<Limits> = {},
) => conform({ command: await at.fake(body, options) }, limits);

const EXAMPLE_COMMANDS = new Set(SCHEMA.commands.map((c) => c.command));

export const exampleCalls = async (at: Scratch): Promise<Logged[]> =>
  (await at.calls()).filter((c) => EXAMPLE_COMMANDS.has(c.argv[0] ?? ""));

export const isRunning = (pid: number): boolean => {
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

export const pidsIn = async (file: string): Promise<number[]> =>
  (await readFile(file, "utf8")).trimEnd().split("\n").map(Number);

export const killStrays = (pids: readonly number[]): void => {
  for (const pid of pids.filter(isRunning)) process.kill(pid, "SIGKILL");
};

const killGroups = (leaders: readonly number[]): void => {
  for (const leader of new Set(leaders)) {
    try {
      process.kill(-leader, "SIGKILL");
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code !== "ESRCH" && code !== "EPERM") throw error;
    }
  }
};
