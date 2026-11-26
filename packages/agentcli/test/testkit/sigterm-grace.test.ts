import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect } from "vitest";
import { z } from "zod";

import { checkConformance } from "../../src/testkit/index.ts";
import { check, SCHEMA, SPAWN_TEST_MS, test } from "./fake.ts";

const CANDIDATE_MS = 3_000;
const CANDIDATE_MARGIN_MS = 200;
const JUST_PAST_CANDIDATE_MS = CANDIDATE_MS + CANDIDATE_MARGIN_MS;
const OUTLASTS_CANDIDATE_MS = 3_500;
const KEEP_ALIVE_MS = 1_000;

const slowCli = fileURLToPath(new URL("./fixtures/slow-cli.ts", import.meta.url));
const CANCEL_GRACE_MS = 2_000;
const SIGTERM_AFTER_READY_MS = 2_000;

const Trace = z.object({
  mainAt: z.number(),
  readyAt: z.number(),
  sigtermAt: z.number(),
  exitAt: z.number(),
  exitCode: z.number(),
});

const SLOW_DISPOSE_MS = 1_300;

test.each([
  ["", 0],
  [`, its Resource taking ${SLOW_DISPOSE_MS} ms to dispose,`, SLOW_DISPOSE_MS],
])(
  "a CLI on the kernel, ready before SIGTERM and ignoring it past the grace%s exits 143 and passes sigterm-grace, signalled 2 s after it is ready",
  async (_, disposeMs) => {
    const dir = await mkdtemp(join(tmpdir(), "testkit-slow-"));
    try {
      const traceFile = join(dir, "trace.ndjson");
      const { ran, failures } = await checkConformance({
        command: [process.execPath, "--conditions=source", slowCli],
        env: { SLOW_CLI_TRACE: traceFile, SLOW_CLI_DISPOSE_MS: String(disposeMs) },
      });
      expect(failures).toEqual([]);
      expect(ran).toContain("sigterm-grace");
      const signalled = (await readFile(traceFile, "utf8"))
        .trimEnd()
        .split("\n")
        .map((line): unknown => JSON.parse(line))
        .filter((line) => z.object({ sigtermAt: z.number() }).safeParse(line).success)
        .map((line) => Trace.parse(line));
      const [{ mainAt, readyAt, sigtermAt, exitAt, exitCode }] = z.tuple([Trace]).parse(signalled);
      expect(sigtermAt - mainAt).toBeGreaterThanOrEqual(SIGTERM_AFTER_READY_MS);
      expect(readyAt).toBeLessThan(sigtermAt);
      expect(exitAt - sigtermAt).toBeGreaterThanOrEqual(CANCEL_GRACE_MS + disposeMs);
      expect(exitCode).toBe(143);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  SPAWN_TEST_MS,
);

const forwardingLauncher = fileURLToPath(
  new URL("./fixtures/forwarding-launcher.ts", import.meta.url),
);

test(
  "a CLI on the kernel run through a launcher that forwards SIGTERM gets one SIGTERM, completes its shutdown, and passes sigterm-grace",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "testkit-launcher-"));
    try {
      const traceFile = join(dir, "trace.ndjson");
      const { ran, failures } = await checkConformance({
        command: [
          process.execPath,
          forwardingLauncher,
          process.execPath,
          "--conditions=source",
          slowCli,
        ],
        env: { SLOW_CLI_TRACE: traceFile, SLOW_CLI_DISPOSE_MS: String(SLOW_DISPOSE_MS) },
      });
      expect(failures).toEqual([]);
      expect(ran).toContain("sigterm-grace");
      const signalled = (await readFile(traceFile, "utf8"))
        .trimEnd()
        .split("\n")
        .map((line): unknown => JSON.parse(line))
        .filter((line) => z.object({ sigtermAt: z.number() }).safeParse(line).success)
        .map((line) => Trace.parse(line));
      const [{ sigtermAt, exitAt, exitCode }] = z.tuple([Trace]).parse(signalled);
      expect(exitAt - sigtermAt).toBeGreaterThanOrEqual(CANCEL_GRACE_MS + SLOW_DISPOSE_MS);
      expect(exitCode).toBe(143);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  SPAWN_TEST_MS,
);

const slowStartCli = fileURLToPath(new URL("./fixtures/slow-start-cli.ts", import.meta.url));

test(
  "a CLI on the kernel that starts slowly, then ends at once, is not picked for sigterm-grace",
  async () => {
    const { ran, failures } = await checkConformance({
      command: [process.execPath, "--conditions=source", slowStartCli],
    });
    expect(failures).toEqual([]);
    expect(ran).not.toContain("sigterm-grace");
  },
  SPAWN_TEST_MS,
);

const tsx = fileURLToPath(new URL("../../../../node_modules/.bin/tsx", import.meta.url));

test(
  "a CLI on the kernel run through the tsx launcher signals ready through it and passes sigterm-grace",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "testkit-tsx-"));
    try {
      const { ran, failures } = await checkConformance({
        command: [tsx, slowCli],
        env: { SLOW_CLI_TRACE: join(dir, "trace.ndjson") },
      });
      expect(failures).toEqual([]);
      expect(ran).toContain("sigterm-grace");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  SPAWN_TEST_MS,
);

const hookCli = fileURLToPath(new URL("./fixtures/hook-cli.ts", import.meta.url));

test(
  "a CLI whose command ends 1.2 s after SIGTERM, with an onRunEnd that waits for its signal, passes sigterm-grace",
  async () => {
    const { ran, failures } = await checkConformance({
      command: [process.execPath, "--conditions=source", hookCli],
    });
    expect(failures).toEqual([]);
    expect(ran).toContain("sigterm-grace");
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
      `const done = setTimeout(() => out("{}"), ${OUTLASTS_CANDIDATE_MS});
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

const KILLED_BY_SIGTERM =
  /^killed by SIGTERM after \d+ ms: the command's own process died from the signal; a wrapper in `command` must exec the CLI or forward signals to it$/;

test(
  "a CLI run by a shell that does not exec it fails sigterm-grace, saying the command's own process died from the signal",
  async () => {
    const { failures } = await checkConformance({
      command: [
        "/bin/sh",
        "-c",
        '"$0" "$@"; exit $?',
        process.execPath,
        "--conditions=source",
        slowCli,
      ],
    });
    expect(failures).toEqual([
      {
        check: "sigterm-grace",
        argv: ["slow"],
        expected: "an exit of its own after SIGTERM, not death by the signal",
        actual: expect.stringMatching(KILLED_BY_SIGTERM),
      },
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "a call killed by SIGTERM's default action fails sigterm-grace",
  async ({ at }) => {
    const { failures } = await check(at, `setTimeout(() => out("{}"), ${OUTLASTS_CANDIDATE_MS});`, {
      schema: SHOW_ONLY,
    });
    expect(failures).toEqual([
      {
        check: "sigterm-grace",
        argv: SHOW,
        expected: "an exit of its own after SIGTERM, not death by the signal",
        actual: expect.stringMatching(KILLED_BY_SIGTERM),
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
setTimeout(() => { fail("NOT_FOUND", 3); process.exit(143); }, ${JUST_PAST_CANDIDATE_MS});`,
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
      `const done = setTimeout(() => out("{}"), ${OUTLASTS_CANDIDATE_MS});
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
  "a call still running 5000 ms after SIGTERM is killed and fails sigterm-grace, whatever it would print",
  async ({ at }) => {
    const { failures } = await check(
      at,
      `const done = setTimeout(() => out("{}"), ${OUTLASTS_CANDIDATE_MS});
process.on("SIGTERM", () => {
  clearTimeout(done);
  setTimeout(() => process.exit(143), 6500);
});`,
      { schema: SHOW_ONLY },
    );
    expect(failures).toEqual([
      {
        check: "sigterm-grace",
        argv: SHOW,
        expected: "exits within 5000 ms after SIGTERM",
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
      `const done = setTimeout(() => out("{}"), ${OUTLASTS_CANDIDATE_MS});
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
setTimeout(() => out("{}"), shows === 1 ? ${JUST_PAST_CANDIDATE_MS} : 1500);`,
      { schema: SHOW_ONLY },
    );
    expect(failures).toEqual([]);
    expect(ran).not.toContain("sigterm-grace");
  },
  SPAWN_TEST_MS,
);

test(
  "a CRLF Error Line before a log line, then exit 143 past the grace, fails sigterm-grace",
  async ({ at }) => {
    const { failures } = await check(
      at,
      `const done = setTimeout(() => out("{}"), ${OUTLASTS_CANDIDATE_MS});
process.on("SIGTERM", () => {
  clearTimeout(done);
  process.stderr.write(${JSON.stringify(`${ERROR_LINE}\r\n`)});
  err("shutting down");
  setTimeout(() => process.exit(143), 2700);
});`,
      { schema: SHOW_ONLY },
    );
    expect(failures).toEqual([
      {
        check: "sigterm-grace",
        argv: SHOW,
        expected: "exit code 143 with no Framework Line, once 2000 ms pass after SIGTERM",
        actual: expect.stringMatching(/^exit code 143 after \d+ ms: shutting down$/),
      },
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "a call that runs 3 s without signalling ready is not picked for sigterm-grace",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
      `setTimeout(() => out("{}"), ${OUTLASTS_CANDIDATE_MS});`,
      {
        schema: SHOW_ONLY,
        signalsReady: false,
      },
    );
    expect(failures).toEqual([]);
    expect(ran).not.toContain("sigterm-grace");
  },
  SPAWN_TEST_MS,
);

test(
  "a signalled call that exits by itself without signalling ready gives no verdict",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
      `const ENDED = LOG + ".ended";
if (!existsSync(ENDED)) ready();
setTimeout(() => {
  out("{}");
  appendFileSync(ENDED, "");
}, ${OUTLASTS_CANDIDATE_MS});`,
      { schema: SHOW_ONLY, signalsReady: false },
    );
    expect(failures).toEqual([]);
    expect(ran).not.toContain("sigterm-grace");
  },
  SPAWN_TEST_MS,
);

test(
  "a call that sends something other than a newline to AGENTCLI_READY_SOCKET is not ready, so not picked for sigterm-grace",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
      `send("not a newline");
setTimeout(() => out("{}"), ${OUTLASTS_CANDIDATE_MS});`,
      { schema: SHOW_ONLY, signalsReady: false },
    );
    expect(failures).toEqual([]);
    expect(ran).not.toContain("sigterm-grace");
  },
  SPAWN_TEST_MS,
);

test(
  "a signalled call that exits by itself without signalling ready gives no verdict, though its own call exited 143 with no signal",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
      `const ENDED = LOG + ".ended";
if (!existsSync(ENDED)) ready();
process.on("SIGTERM", () => {});
setTimeout(() => {
  fail("NOT_FOUND", 3);
  appendFileSync(ENDED, "");
  process.exit(143);
}, ${JUST_PAST_CANDIDATE_MS});`,
      { schema: SHOW_ONLY, signalsReady: false },
    );
    expect(failures.filter((f) => f.check === "sigterm-grace")).toEqual([]);
    expect(ran).not.toContain("sigterm-grace");
  },
  SPAWN_TEST_MS,
);

const MAKE_ONLY = { ...SCHEMA, commands: SCHEMA.commands.filter((c) => c.command === "make") };
const LATE_READY_MS = 9_000;

test(
  "a signalled call that signals ready 9 s after it starts still gets SIGTERM 2 s after the signal, and the full grace after it",
  async ({ at }) => {
    const { ran, failures } = await check(
      at,
      `const ENDED = LOG + ".ended";
const run = () => {
  ready();
  const done = setTimeout(() => {
    out("{}");
    appendFileSync(ENDED, "");
  }, ${OUTLASTS_CANDIDATE_MS});
  process.on("SIGTERM", () => {
    clearTimeout(done);
    process.exit(143);
  });
};
if (existsSync(ENDED)) setTimeout(run, ${LATE_READY_MS});
else run();`,
      { schema: MAKE_ONLY, signalsReady: false },
    );
    expect(failures).toEqual([]);
    expect(ran).toContain("sigterm-grace");
  },
  SPAWN_TEST_MS,
);

const NEVER_READY_MS = 11_000;

test(
  "a signalled call killed by the deadline before it signals ready fails as never ready, not as past the grace",
  async ({ at }) => {
    const { failures } = await check(
      at,
      `const ENDED = LOG + ".ended";
const run = () => {
  ready();
  setTimeout(() => {
    out("{}");
    appendFileSync(ENDED, "");
  }, ${OUTLASTS_CANDIDATE_MS});
};
if (existsSync(ENDED)) setTimeout(run, ${NEVER_READY_MS});
else run();`,
      { schema: MAKE_ONLY, signalsReady: false },
    );
    expect(failures).toEqual([
      {
        check: "sigterm-grace",
        argv: ["make", "--dry-run"],
        expected:
          "a readiness signal on AGENTCLI_READY_SOCKET, then an exit of its own after SIGTERM",
        actual: "never signalled ready within 10000 ms; killed",
      },
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "a signalled call that signals ready, then exits 0 while a grandchild holds its stdout, is reported as such, not as past a SIGTERM never sent",
  async ({ at }) => {
    const { failures } = await check(
      at,
      `const ENDED = LOG + ".ended";
if (existsSync(ENDED)) {
  const { spawn } = await import("node:child_process");
  spawn("sleep", ["60"], { stdio: ["ignore", "inherit", "ignore"] }).unref();
  send("\\n", () => process.exit(0));
} else {
  ready();
  setTimeout(() => {
    out("{}");
    appendFileSync(ENDED, "");
  }, ${OUTLASTS_CANDIDATE_MS});
}`,
      { schema: MAKE_ONLY, signalsReady: false },
    );
    expect(failures).toEqual([
      {
        check: "sigterm-grace",
        argv: ["make", "--dry-run"],
        expected: "exits within 10000 ms",
        actual:
          "exit code 0, but its stdout or stderr stayed open until the 10000 ms deadline; killed",
      },
    ]);
  },
  SPAWN_TEST_MS,
);

const BLOCKED_MS = 3_500;
const POLL_MS = 10;

test(
  "a call that exits 143 2150 ms after SIGTERM passes sigterm-grace though the testkit's event loop was blocked across the deadline",
  async ({ at }) => {
    const marker = join(at.dir, "sigterm");
    const watch = setInterval(() => {
      if (!existsSync(marker)) return;
      clearInterval(watch);
      const end = performance.now() + BLOCKED_MS;
      while (performance.now() < end) {
        // Keeps the testkit's event loop busy, as a loaded machine would.
      }
    }, POLL_MS);
    try {
      const { ran, failures } = await check(
        at,
        `const done = setTimeout(() => out("{}"), ${OUTLASTS_CANDIDATE_MS});
process.on("SIGTERM", () => {
  clearTimeout(done);
  appendFileSync(${JSON.stringify(marker)}, "");
  setTimeout(() => process.exit(143), 2150);
});`,
        { schema: SHOW_ONLY },
      );
      expect(failures).toEqual([]);
      expect(ran).toContain("sigterm-grace");
    } finally {
      clearInterval(watch);
    }
  },
  SPAWN_TEST_MS,
);

const KILL_AFTER_SIGTERM_MS = 5_000;
const KILL_SETTLE_MS = 1_500;

test(
  "a call deaf to SIGTERM gets SIGKILL 5000 ms after the signal, with no second SIGTERM and wait",
  async ({ at }) => {
    const marker = join(at.dir, "sigterm");
    const { failures } = await check(
      at,
      `const done = setTimeout(() => out("{}"), ${OUTLASTS_CANDIDATE_MS});
process.on("SIGTERM", () => {
  clearTimeout(done);
  appendFileSync(${JSON.stringify(marker)}, "x");
  setInterval(() => {}, ${KEEP_ALIVE_MS});
});`,
      { schema: SHOW_ONLY },
    );
    const ended = Date.now();
    expect(failures).toEqual([
      {
        check: "sigterm-grace",
        argv: SHOW,
        expected: "exits within 5000 ms after SIGTERM",
        actual: "still running; killed",
      },
    ]);
    expect(await readFile(marker, "utf8")).toBe("x");
    expect(ended - (await stat(marker)).mtimeMs).toBeLessThan(
      KILL_AFTER_SIGTERM_MS + KILL_SETTLE_MS,
    );
  },
  SPAWN_TEST_MS,
);
