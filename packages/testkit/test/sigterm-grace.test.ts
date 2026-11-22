import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { z } from "zod";
import { checkConformance } from "../src/index.ts";
import { check, SCHEMA, SPAWN_TEST_MS, test } from "./fake.ts";

const slowCli = fileURLToPath(new URL("./fixtures/slow-cli.ts", import.meta.url));
const CANCEL_GRACE_MS = 2_000;

const Trace = z.object({
  readyAt: z.number(),
  sigtermAt: z.number(),
  exitAt: z.number(),
  exitCode: z.number(),
});

test(
  "a CLI on the kernel, ready before SIGTERM and ignoring it past the grace, exits 143 and passes sigterm-grace",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "testkit-slow-"));
    try {
      const traceFile = join(dir, "trace.ndjson");
      const { ran, failures } = await checkConformance({
        command: [process.execPath, "--conditions=source", slowCli],
        env: { SLOW_CLI_TRACE: traceFile },
      });
      expect(failures).toEqual([]);
      expect(ran).toContain("sigterm-grace");
      const signalled = (await readFile(traceFile, "utf8"))
        .trimEnd()
        .split("\n")
        .map((line): unknown => JSON.parse(line))
        .filter((line) => z.object({ sigtermAt: z.number() }).safeParse(line).success)
        .map((line) => Trace.parse(line));
      const [{ readyAt, sigtermAt, exitAt, exitCode }] = z.tuple([Trace]).parse(signalled);
      expect(readyAt).toBeLessThan(sigtermAt);
      expect(exitAt - sigtermAt).toBeGreaterThanOrEqual(CANCEL_GRACE_MS);
      expect(exitCode).toBe(143);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  SPAWN_TEST_MS,
);

const SHOW_ONLY = { ...SCHEMA, commands: SCHEMA.commands.filter((c) => c.command === "show") };
const SHOW = ["show", "a b"];
const ERROR_LINE = JSON.stringify({
  error: { code: "NOT_FOUND", message: "Failed.", retryable: false },
});

test(
  "a call that prints an Error Line past the grace after SIGTERM fails sigterm-grace",
  async ({ at }) => {
    const { failures } = await check(
      at,
      `const done = setTimeout(() => out("{}"), 3500);
process.on("SIGTERM", () => {
  clearTimeout(done);
  setTimeout(() => fail("NOT_FOUND", 3), 2700);
});`,
      { schema: SHOW_ONLY },
    );
    expect(failures).toEqual([
      {
        check: "sigterm-grace",
        argv: SHOW,
        expected: "exit code 143 with no Framework Line, once 2000 ms pass after SIGTERM",
        actual: expect.stringMatching(/^exit code 3 after \d+ ms: \{"error":\{"code":"NOT_FOUND"/),
      },
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "a call killed by SIGTERM's default action fails sigterm-grace",
  async ({ at }) => {
    const { failures } = await check(at, `setTimeout(() => out("{}"), 3500);`, {
      schema: SHOW_ONLY,
    });
    expect(failures).toEqual([
      {
        check: "sigterm-grace",
        argv: SHOW,
        expected: "an exit of its own after SIGTERM, not death by the signal",
        actual: expect.stringMatching(/^killed by SIGTERM after \d+ ms$/),
      },
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "a call that exits 143 on its own, with no signal sent, fails sigterm-grace",
  async ({ at }) => {
    const { failures } = await check(
      at,
      `process.on("SIGTERM", () => {});
setTimeout(() => { fail("NOT_FOUND", 3); process.exit(143); }, 3200);`,
      { schema: SHOW_ONLY },
    );
    expect(failures).toContainEqual({
      check: "sigterm-grace",
      argv: SHOW,
      expected: "an exit code other than 143 when no signal is sent",
      actual: "exit code 143 with no signal sent",
    });
  },
  SPAWN_TEST_MS,
);

test(
  "a call that prints an Error Line, then a log line, then exits 143 after SIGTERM fails sigterm-grace",
  async ({ at }) => {
    const { failures } = await check(
      at,
      `const done = setTimeout(() => out("{}"), 3500);
process.on("SIGTERM", () => {
  clearTimeout(done);
  err(${JSON.stringify(ERROR_LINE)});
  err("shutting down");
  process.exit(143);
});`,
      { schema: SHOW_ONLY },
    );
    expect(failures).toEqual([
      {
        check: "sigterm-grace",
        argv: SHOW,
        expected: "no Framework Line with exit code 143 after SIGTERM",
        actual: expect.stringMatching(/^exit code 143 after \d+ ms: shutting down$/),
      },
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "a call still running 3000 ms after SIGTERM is killed and fails sigterm-grace, whatever it would print",
  async ({ at }) => {
    const { failures } = await check(
      at,
      `const done = setTimeout(() => out("{}"), 3500);
process.on("SIGTERM", () => {
  clearTimeout(done);
  setTimeout(() => process.exit(143), 4500);
});`,
      { schema: SHOW_ONLY },
    );
    expect(failures).toEqual([
      {
        check: "sigterm-grace",
        argv: SHOW,
        expected: "exits within 3000 ms after SIGTERM",
        actual: "still running; killed",
      },
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "a call that installs its SIGTERM handler 1.5 s in, then exits 143 past the grace, passes sigterm-grace",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
      `const done = setTimeout(() => out("{}"), 3500);
setTimeout(() => {
  process.on("SIGTERM", () => {
    clearTimeout(done);
    setTimeout(() => process.exit(143), 2200);
  });
}, 1500);`,
      { schema: SHOW_ONLY },
    );
    expect(failures).toEqual([]);
    expect(ran).toContain("sigterm-grace");
  },
  SPAWN_TEST_MS,
);

test(
  "a call that ends before the SIGTERM is sent gives no verdict, though its own call took 3 s",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
      `const shows = readFileSync(LOG, "utf8").split("\\n").filter((line) => line.includes('"argv":["show"')).length;
setTimeout(() => out("{}"), shows === 1 ? 3200 : 1500);`,
      { schema: SHOW_ONLY },
    );
    expect(failures).toEqual([]);
    expect(ran).not.toContain("sigterm-grace");
  },
  SPAWN_TEST_MS,
);
