import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import {
  type Clock,
  createCli,
  defineCommand,
  defineResource,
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

const MILK = ["todo", "add", "--title", "milk"];

test.each([
  [
    "addEventListener",
    (signal: AbortSignal, boom: () => never) => signal.addEventListener("abort", boom),
  ],
  [
    "onabort",
    (signal: AbortSignal, boom: () => never) => {
      // oxlint-disable-next-line unicorn/prefer-add-event-listener -- the case under test is a hook that sets onabort
      signal.onabort = boom;
    },
  ],
] as const)(
  "an abort listener added with %s that throws at the deadline is logged and crashes nothing",
  async (_how, listen) => {
    vi.useFakeTimers();
    const boom = (): never => {
      throw new Error("listener broke");
    };
    const call = cliWith((_run, ctx) => {
      listen(ctx.signal, boom);
      return new Promise<void>(() => undefined);
    }).run(MILK);
    await vi.advanceTimersByTimeAsync(RUN_END_GRACE_MS);
    const r = await call;
    expect([r.exitCode, r.data]).toEqual([0, { title: "milk" }]);
    expect(r.stderr.split("\n")).toEqual([
      "onRunEnd failed: listener broke",
      `onRunEnd did not end within ${RUN_END_GRACE_MS} ms; moving on.`,
    ]);
  },
);

test("an abort listener that throws when the hook settles is logged", async () => {
  const r = await cliWith((_run, ctx) => {
    ctx.signal.addEventListener("abort", () => {
      throw new Error("listener broke");
    });
  }).run(MILK);
  expect([r.exitCode, r.stderr]).toEqual([0, "onRunEnd failed: listener broke"]);
});

const throwingMessage = (): Error => {
  const error = new Error("unused");
  Object.defineProperty(error, "message", {
    get: () => {
      throw new Error("no message");
    },
  });
  return error;
};

test.each([
  ["an object with no prototype", () => Object.create(null) as unknown],
  ["an Error whose message getter throws", throwingMessage],
])("a hook that throws %s is logged without failing the run", async (_what, thrown) => {
  const r = await cliWith(() => {
    throw thrown();
  }).run(MILK);
  expect([r.exitCode, r.data]).toEqual([0, { title: "milk" }]);
  expect(r.stderr).toBe("onRunEnd failed: a value that cannot be described");
});

test("a request the hook does not await is cancelled once the hook returns, and logged", async () => {
  let requestSignal: AbortSignal | undefined;
  const send = vi.fn<typeof fetch>(
    (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        requestSignal = init?.signal ?? undefined;
        requestSignal?.addEventListener("abort", () => reject(requestSignal?.reason));
      }),
  );
  let hookSignal: AbortSignal | undefined;
  const r = await cliWith((_run, ctx) => {
    hookSignal = ctx.signal;
    void ctx.fetch("https://runs.example/v1/runs", { method: "POST", body: "{}" });
  }).run(MILK, { fetch: send });
  expect([hookSignal?.aborted, requestSignal?.aborted]).toEqual([true, true]);
  expect([r.exitCode, r.stderr]).toEqual([
    0,
    "onRunEnd returned with requests still running; they were cancelled.",
  ]);
});

const DISPOSE_GRACE_MS = 2000;
const CANCEL_GRACE_MS = 2000;
const SLOW_CREATE_MS = 2200;

const stuckCli = (resource: ReturnType<typeof defineResource>, onRunEnd: OnRunEnd) =>
  createCli({
    name: "x",
    version: "1.2.3",
    commands: {
      wait: defineCommand({
        description: "Wait for ever.",
        input: z.object({}),
        uses: { resource },
        examples: [{ input: {} }],
        run: () => new Promise<null>(() => undefined),
      }),
    },
    onRunEnd,
  });

test("after a signal, the hook starts only once a Resource created past the grace is disposed", async () => {
  vi.useFakeTimers();
  let disposed = false;
  let seen: boolean | undefined;
  const slow = defineResource({
    create: () => new Promise<string>((resolve) => setTimeout(() => resolve("db"), SLOW_CREATE_MS)),
    dispose: () => {
      disposed = true;
    },
  });
  const cancel = new AbortController();
  const call = stuckCli(slow, () => {
    seen = disposed;
  }).run(["wait"], { signal: cancel.signal });
  await vi.advanceTimersByTimeAsync(0);
  cancel.abort("SIGTERM");
  await vi.advanceTimersByTimeAsync(SLOW_CREATE_MS);
  const r = await call;
  expect([r.exitCode, seen]).toEqual([143, true]);
});

const disposingIn = (ms: number) =>
  defineResource({
    create: () => "db",
    dispose: () => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  });

test("on a cancelled run the hook gets only what is left of the shutdown grace", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  const DISPOSE_MS = 1800;
  let abortedAfterMs: number | undefined;
  const cancel = new AbortController();
  const call = stuckCli(
    disposingIn(DISPOSE_MS),
    (_run, ctx) =>
      new Promise<void>(() => {
        ctx.signal.addEventListener("abort", () => {
          abortedAfterMs = Date.now() - signalledAt;
        });
      }),
  ).run(["wait"], { signal: cancel.signal });
  await vi.advanceTimersByTimeAsync(0);
  const signalledAt = Date.now();
  cancel.abort("SIGTERM");
  await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS + DISPOSE_GRACE_MS);
  const r = await call;
  const left = CANCEL_GRACE_MS + DISPOSE_GRACE_MS - CANCEL_GRACE_MS - DISPOSE_MS;
  expect([r.exitCode, abortedAfterMs]).toEqual([143, CANCEL_GRACE_MS + DISPOSE_GRACE_MS]);
  expect(r.stderr).toBe(`onRunEnd did not end within ${left} ms; moving on.`);
});

test("on a cancelled run whose shutdown grace is spent, the hook is not called", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  let called = false;
  const cancel = new AbortController();
  const call = stuckCli(disposingIn(DISPOSE_GRACE_MS + 500), () => {
    called = true;
  }).run(["wait"], { signal: cancel.signal });
  await vi.advanceTimersByTimeAsync(0);
  cancel.abort("SIGTERM");
  await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS + DISPOSE_GRACE_MS);
  const r = await call;
  expect([r.exitCode, called]).toEqual([143, false]);
  expect(r.stderr.split("\n")).toEqual([
    `Resource "resource" was not disposed within ${DISPOSE_GRACE_MS} ms; moving on.`,
    "onRunEnd was not called: the shutdown grace had run out.",
  ]);
});

test("the hook gets a frozen copy of the run, so changing it cannot reach the CLI", async () => {
  let run: RunEnd | undefined;
  const cli = cliWith((seen) => {
    run = seen;
    Object.assign(seen.command ?? [], { 0: "changed" });
  });
  const before = JSON.stringify(cli.schema());
  const r = await cli.run(MILK);
  expect(JSON.stringify(cli.schema())).toBe(before);
  expect([run, run?.command, run?.outcome].every(Object.isFrozen)).toBe(true);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toMatch(/^onRunEnd failed: /);
});

test("a hook that blocks past its grace is logged as an overrun once it returns", async () => {
  const r = await cliWith(() => {
    time.advance(RUN_END_GRACE_MS + 300);
  }).run(MILK, { clock: time.clock });
  expect([r.exitCode, r.data]).toEqual([0, { title: "milk" }]);
  expect(r.stderr).toBe(`onRunEnd did not end within ${RUN_END_GRACE_MS} ms; moving on.`);
});
