import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import {
  type Clock,
  createCli,
  defineCommand,
  type OnRunEnd,
  type RunEnd,
  type RunEndContext,
} from "../src/index.ts";

const manualClock = (start: number) => {
  let now = start;
  const clock: Clock = { now: () => now, sleep: async () => undefined };
  return {
    clock,
    advance: (ms: number) => {
      now += ms;
    },
  };
};

const RUN_MS = 250;
const time = manualClock(1000);

const commands = {
  todo: {
    add: defineCommand({
      description: "Add a todo.",
      input: z.object({ title: z.string().describe("Title") }),
      errors: { CONFLICT: { exit: "failure", description: "The title is taken." } },
      examples: [{ input: { title: "milk" } }],
      run: ({ title }, ctx) => {
        time.advance(RUN_MS);
        if (title === "taken") throw ctx.fail("CONFLICT", "A todo titled taken exists.");
        return { title };
      },
    }),
    clear: defineCommand({
      description: "Clear every todo.",
      input: z.object({}),
      output: z.null(),
      effect: "write",
      examples: [{ input: {} }],
      plan: () => ({ cleared: 2 }),
      apply: () => null,
    }),
  },
};

const cliWith = (onRunEnd: OnRunEnd) =>
  createCli({ name: "x", version: "1.2.3", commands, onRunEnd });

const recording = () => {
  const ends: RunEnd[] = [];
  return {
    ends,
    cli: cliWith((run) => {
      ends.push(run);
    }),
  };
};

test("a run that succeeds reports its command path, ok, the version and its times", async () => {
  const { cli, ends } = recording();
  const startedAt = time.clock.now();
  const r = await cli.run(["todo", "add", "--title", "milk"], { clock: time.clock });
  expect(r.exitCode).toBe(0);
  expect(ends).toEqual([
    {
      command: ["todo", "add"],
      outcome: { kind: "ok" },
      cliVersion: "1.2.3",
      startedAt,
      durationMs: RUN_MS,
      dryRun: false,
    },
  ]);
});

const outcomeOf = async (argv: readonly string[], signal?: AbortSignal) => {
  const { cli, ends } = recording();
  const r = await cli.run(argv, signal ? { signal } : {});
  return { r, end: ends[0], count: ends.length };
};

test("a command that fails reports its code, exit code and message", async () => {
  const { r, end } = await outcomeOf(["todo", "add", "--title", "taken"]);
  expect(end?.command).toEqual(["todo", "add"]);
  expect(end?.outcome).toEqual({
    kind: "error",
    code: "CONFLICT",
    exitCode: r.exitCode,
    message: "A todo titled taken exists.",
  });
  expect(r.error?.code).toBe("CONFLICT");
});

test("a failure on a TTY is reported as in JSON mode", async () => {
  const { cli, ends } = recording();
  const r = await cli.run(["todo", "add", "--title", "taken"], { isTTY: true });
  expect(ends[0]?.outcome).toEqual({
    kind: "error",
    code: "CONFLICT",
    exitCode: r.exitCode,
    message: "A todo titled taken exists.",
  });
});

test("a parse failure on a resolved command names the command and the usage code", async () => {
  const { r, end } = await outcomeOf(["todo", "add", "--nope"]);
  expect(end?.command).toEqual(["todo", "add"]);
  expect(end?.outcome).toMatchObject({ kind: "error", code: "UNKNOWN_FLAG", exitCode: r.exitCode });
});

test("an unknown command reports no command", async () => {
  const { r, end } = await outcomeOf(["todo", "nope"]);
  expect(end?.command).toBeNull();
  expect(end?.outcome).toMatchObject({ kind: "error", code: r.error?.code, exitCode: r.exitCode });
});

test.each([
  [
    ["todo", "add", "--help"],
    ["todo", "add"],
  ],
  [
    ["todo", "add", "--schema"],
    ["todo", "add"],
  ],
  [["--version"], null],
  [["todo"], null],
  [["--schema"], null],
])("%j reports ok once, with command %j", async (argv, command) => {
  const { r, end, count } = await outcomeOf(argv);
  expect(r.exitCode).toBe(0);
  expect(count).toBe(1);
  expect(end).toMatchObject({ command, outcome: { kind: "ok" }, dryRun: false });
});

test("a dry run reports dryRun, and a run without --dry-run does not", async () => {
  expect((await outcomeOf(["todo", "clear", "--dry-run"])).end).toMatchObject({
    command: ["todo", "clear"],
    outcome: { kind: "ok" },
    dryRun: true,
  });
  expect((await outcomeOf(["todo", "clear"])).end?.dryRun).toBe(false);
});

test.each([
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const)("a run cancelled by %s reports CANCELLED with exit %i", async (signal, exitCode) => {
  const cancel = new AbortController();
  cancel.abort(signal);
  const { r, end } = await outcomeOf(["todo", "add", "--title", "milk"], cancel.signal);
  expect(r.exitCode).toBe(exitCode);
  expect(end?.command).toEqual(["todo", "add"]);
  expect(end?.outcome).toEqual({
    kind: "error",
    code: "CANCELLED",
    exitCode,
    message: `"x todo add" was cancelled by ${signal}.`,
  });
});

test("the hook never sees the input: no field of what it gets holds the title", async () => {
  const { cli, ends } = recording();
  await cli.run(["todo", "add", "--title", "secret-title"]);
  await cli.run(["todo", "add", "--title", "secret-title", "--bogus"]);
  expect(JSON.stringify(ends)).not.toContain("secret-title");
});

test("the hook's log lines come before the Error Line, and the result is unchanged", async () => {
  const plain = await createCli({ name: "x", version: "1.2.3", commands }).run([
    "todo",
    "add",
    "--title",
    "taken",
  ]);
  const r = await cliWith((_run, ctx) => ctx.log("sent")).run(["todo", "add", "--title", "taken"]);
  expect(r.stderr.split("\n")).toEqual(["sent", plain.stderr]);
  expect([r.exitCode, r.stdout, r.error]).toEqual([plain.exitCode, plain.stdout, plain.error]);
});

test("a hook that throws is logged and leaves exit 0 and the data", async () => {
  const r = await cliWith(() => {
    throw new Error("disk full");
  }).run(["todo", "add", "--title", "milk"]);
  expect([r.exitCode, r.data]).toEqual([0, { title: "milk" }]);
  expect(r.stderr).toBe("onRunEnd failed: disk full");
});

test("a hook that rejects before a dry run's line keeps the dryRun line last", async () => {
  const r = await cliWith(async () => {
    throw new Error("offline");
  }).run(["todo", "clear", "--dry-run"]);
  const lines = r.stderr.split("\n");
  expect(lines[0]).toBe("onRunEnd failed: offline");
  expect(JSON.parse(lines.at(-1) ?? "")).toEqual({ dryRun: r.dryRun });
});

const RUN_END_GRACE_MS = 2000;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  process.exitCode = 0;
});

test("a hook past its grace sees its signal abort, is logged, and the run keeps its result", async () => {
  vi.useFakeTimers();
  let aborted = false;
  const cli = cliWith(
    (_run, ctx) =>
      new Promise<void>(() => {
        ctx.signal.addEventListener("abort", () => {
          aborted = true;
        });
      }),
  );
  const call = cli.run(["todo", "add", "--title", "milk"]);
  await vi.advanceTimersByTimeAsync(RUN_END_GRACE_MS - 1);
  expect(aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  const r = await call;
  expect([r.exitCode, r.data, aborted]).toEqual([0, { title: "milk" }, true]);
  expect(r.stderr).toBe(`onRunEnd did not end within ${RUN_END_GRACE_MS} ms; moving on.`);
});

test("the hook gets the run's clock, the config folder, and a fetch that sends with the run's fetch", async () => {
  let seen: Omit<RunEndContext, "fetch" | "log" | "signal"> | undefined;
  let status = 0;
  const send = vi.fn<typeof fetch>(async () => new Response("{}", { status: 202 }));
  const cli = cliWith(async (_run, ctx) => {
    seen = { clock: ctx.clock, configDir: ctx.configDir };
    status = (await ctx.fetch("https://runs.example/v1/runs", { method: "POST", body: "{}" }))
      .status;
  });
  await cli.run(["todo", "add", "--title", "milk"], {
    clock: time.clock,
    env: { XDG_CONFIG_HOME: "/cfg" },
    fetch: send,
  });
  expect(seen).toEqual({ clock: time.clock, configDir: "/cfg/x" });
  expect([status, send.mock.calls.length]).toEqual([202, 1]);
});

test("a fetch failure inside the hook is logged as the hook's failure", async () => {
  const r = await cliWith(async (_run, ctx) => {
    await ctx.fetch("https://runs.example/v1/runs", { method: "POST", body: "{}" });
  }).run(["todo", "add", "--title", "milk"], {
    fetch: async () => new Response("", { status: 503 }),
  });
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toMatch(/^onRunEnd failed: POST https:\/\/runs\.example\/v1\/runs /);
});

test("main calls the hook before it writes the output, and exits with the run's code", async () => {
  const order: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown, ...rest: unknown[]) => {
    if (String(chunk)) order.push(`out ${String(chunk).trim()}`);
    const callback = rest.find((arg) => typeof arg === "function");
    if (callback) queueMicrotask(() => callback());
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown, ...rest: unknown[]) => {
    if (String(chunk)) order.push(`err ${String(chunk).trim()}`);
    const callback = rest.find((arg) => typeof arg === "function");
    if (callback) queueMicrotask(() => callback());
    return true;
  });
  const exit = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as typeof process.exit);
  await cliWith((run) => {
    order.push(`hook ${run.outcome.kind}`);
  }).main(["todo", "add", "--title", "milk"]);
  expect(order).toEqual(["hook ok", 'out {"title":"milk"}']);
  expect(exit).toHaveBeenCalledWith(0);
});
