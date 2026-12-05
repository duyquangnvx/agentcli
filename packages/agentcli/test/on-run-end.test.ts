import { getEventListeners } from "node:events";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { tempDir } from "../../../scripts/temp-dir.ts";
import {
  type Clock,
  createCli,
  defineCommand,
  defineResource,
  type OnRunEnd,
  type RunEnd,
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

test("under cli.run with no HOME, a hook that never reads ctx.configDir still runs", async () => {
  const { ends, cli } = recording();
  const r = await cli.run(["todo", "add", "--title", "milk"], { env: {} });
  expect(ends).toHaveLength(1);
  expect(r.stderr).toBe("");
});

test("under cli.run with no HOME, a hook that reads ctx.configDir fails with a line saying to pass HOME", async () => {
  const r = await cliWith((_run, ctx) => ctx.log(ctx.configDir)).run(
    ["todo", "add", "--title", "milk"],
    { env: {} },
  );
  expect([r.exitCode, r.data]).toEqual([0, { title: "milk" }]);
  expect(r.stderr).toMatch(/^onRunEnd failed: configDir: .*HOME/);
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
  let seen: { now: number; configDir: string } | undefined;
  let status = 0;
  const send = vi.fn<typeof fetch>(async () => new Response("{}", { status: 202 }));
  const cli = cliWith(async (_run, ctx) => {
    seen = { now: ctx.clock.now(), configDir: ctx.configDir };
    status = (await ctx.fetch("https://runs.example/v1/runs", { method: "POST", body: "{}" }))
      .status;
  });
  await cli.run(["todo", "add", "--title", "milk"], {
    clock: time.clock,
    env: { XDG_CONFIG_HOME: "/cfg" },
    fetch: send,
  });
  expect(seen).toEqual({ now: time.clock.now(), configDir: join("/cfg", "x") });
  expect([status, send.mock.calls.length]).toEqual([202, 1]);
});

test.each([
  [{ HOME: "/home/op" }, join("/home/op", ".config", "x")],
  [{ HOME: "/home/op", XDG_CONFIG_HOME: "" }, join("/home/op", ".config", "x")],
  [{ HOME: "/home/op", XDG_CONFIG_HOME: "/from-env" }, join("/from-env", "x")],
])(
  "the hook's config folder reads XDG_CONFIG_HOME as commands do, from the environment and never the env file, for %j",
  async (env, expected) => {
    const dir = await tempDir("run-end-");
    const envFile = join(dir, ".env");
    await writeFile(envFile, "XDG_CONFIG_HOME=/from-file\n");
    let seen: string | undefined;
    const cli = cliWith((_run, ctx) => {
      seen = ctx.configDir;
    });
    await cli.run(["todo", "add", "--title", "milk"], { env, envFile });
    expect(seen).toBe(expected);
  },
);

test("the hook's fetch names the CLI and agentcli in the User-Agent, as a command's does", async () => {
  const send = vi.fn<typeof fetch>(async () => new Response("{}", { status: 202 }));
  const cli = cliWith(async (_run, ctx) => {
    await ctx.fetch("https://runs.example/v1/runs", { method: "POST", body: "{}" });
  });
  await cli.run(["todo", "add", "--title", "milk"], { fetch: send });
  const headers = new Headers(send.mock.calls[0]?.[1]?.headers);
  expect(headers.get("user-agent")).toMatch(/^x\/1\.2\.3 agentcli\/\S+$/u);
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

const FAKE_TIME = ["setTimeout", "clearTimeout", "Date", "performance"] as const;

test("after a signal, the hook starts only once a Resource created past the grace is disposed, and durationMs runs to then", async () => {
  vi.useFakeTimers({ toFake: [...FAKE_TIME] });
  let disposed = false;
  let seen: boolean | undefined;
  let durationMs: number | undefined;
  const slow = defineResource({
    create: () => new Promise<string>((resolve) => setTimeout(() => resolve("db"), SLOW_CREATE_MS)),
    dispose: () => {
      disposed = true;
    },
  });
  const cancel = new AbortController();
  const call = stuckCli(slow, (run) => {
    seen = disposed;
    durationMs = run.durationMs;
  }).run(["wait"], { signal: cancel.signal });
  await vi.advanceTimersByTimeAsync(0);
  cancel.abort("SIGTERM");
  await vi.advanceTimersByTimeAsync(SLOW_CREATE_MS);
  const r = await call;
  expect([r.exitCode, seen, durationMs]).toEqual([143, true, SLOW_CREATE_MS]);
});

test("after a signal, a create still running of a resource with no dispose does not delay the hook or the exit", async () => {
  vi.useFakeTimers({ toFake: [...FAKE_TIME] });
  let calledAfterMs: number | undefined;
  const hanging = defineResource({ create: () => new Promise<string>(() => undefined) });
  const cancel = new AbortController();
  let ended = false;
  const call = stuckCli(hanging, () => {
    calledAfterMs = Date.now() - signalledAt;
  })
    .run(["wait"], { signal: cancel.signal })
    .finally(() => {
      ended = true;
    });
  await vi.advanceTimersByTimeAsync(0);
  const signalledAt = Date.now();
  cancel.abort("SIGTERM");
  await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS);
  expect(ended).toBe(true);
  const r = await call;
  expect([r.exitCode, r.stderr, calledAfterMs]).toEqual([143, "", CANCEL_GRACE_MS]);
});

test("a run the Cancel Grace ends before it started a job reports CANCELLED naming its command", async () => {
  vi.useFakeTimers({ toFake: [...FAKE_TIME] });
  let end: RunEnd | undefined;
  const cancel = new AbortController();
  const call = stuckCli(defineResource({ create: () => "db" }), (run) => {
    end = run;
  }).run(["wait"], { signal: cancel.signal });
  await vi.advanceTimersByTimeAsync(0);
  cancel.abort("SIGTERM");
  await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS);
  const r = await call;
  expect([r.exitCode, r.stderr]).toEqual([143, ""]);
  expect(end).toMatchObject({
    command: ["wait"],
    outcome: {
      kind: "error",
      code: "CANCELLED",
      exitCode: 143,
      message: '"x wait" was cancelled by SIGTERM.',
    },
  });
});

const disposingIn = (ms: number) =>
  defineResource({
    create: () => "db",
    dispose: () => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  });

test("on a cancelled run the hook gets only what is left of the shutdown grace", async () => {
  vi.useFakeTimers({ toFake: [...FAKE_TIME] });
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
  vi.useFakeTimers({ toFake: [...FAKE_TIME] });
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

test("the hook's abort listeners and onabort run in the order the platform gives them", async () => {
  const order: string[] = [];
  const r = await cliWith((_run, ctx) => {
    ctx.signal.addEventListener("abort", () => order.push("first"));
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- the case under test is a hook that sets onabort
    ctx.signal.onabort = () => order.push("replaced");
    ctx.signal.addEventListener("abort", () => order.push("last"));
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- the case under test is a hook that sets onabort
    ctx.signal.onabort = () => order.push("handler");
  }).run(MILK);
  expect(r.exitCode).toBe(0);
  expect(order).toEqual(["first", "handler", "last"]);
});

test("a hook that changes its ctx.clock leaves the run's clock alone", async () => {
  const shared = manualClock(5000);
  const r = await cliWith((_run, ctx) => {
    Object.assign(ctx.clock, { now: () => 42 });
  }).run(MILK, { clock: shared.clock });
  expect(r.exitCode).toBe(0);
  expect(shared.clock.now()).toBe(5000);
});

test("a hook that awaits, then blocks past its grace, is logged as an overrun", async () => {
  const r = await cliWith(async () => {
    await Promise.resolve();
    time.advance(RUN_END_GRACE_MS + 100);
  }).run(MILK, { clock: time.clock });
  expect([r.exitCode, r.data]).toEqual([0, { title: "milk" }]);
  expect(r.stderr).toBe(`onRunEnd did not end within ${RUN_END_GRACE_MS} ms; moving on.`);
});

test("a run that keeps its own outcome after a signal leaves the hook only what is left of the cancel grace", async () => {
  vi.useFakeTimers({ toFake: [...FAKE_TIME] });
  const AFTER_SIGNAL_MS = 1200;
  let abortedAfterMs: number | undefined;
  const cancel = new AbortController();
  let signalledAt = 0;
  const cli = createCli({
    name: "x",
    version: "1.2.3",
    commands: {
      slow: defineCommand({
        description: "Finish a while after a signal.",
        input: z.object({}),
        examples: [{ input: {} }],
        run: () =>
          new Promise<string>((resolve) => {
            cancel.signal.addEventListener("abort", () =>
              setTimeout(() => resolve("done"), AFTER_SIGNAL_MS),
            );
          }),
      }),
    },
    onRunEnd: (_run, ctx) =>
      new Promise<void>(() => {
        ctx.signal.addEventListener("abort", () => {
          abortedAfterMs = Date.now() - signalledAt;
        });
      }),
  });
  const call = cli.run(["slow"], { signal: cancel.signal });
  await vi.advanceTimersByTimeAsync(0);
  signalledAt = Date.now();
  cancel.abort("SIGTERM");
  await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS);
  const r = await call;
  expect([r.exitCode, r.data, abortedAfterMs]).toEqual([0, "done", CANCEL_GRACE_MS]);
  expect(r.stderr).toBe(
    `onRunEnd did not end within ${CANCEL_GRACE_MS - AFTER_SIGNAL_MS} ms; moving on.`,
  );
});

const countingClock = () => {
  let reads = 0;
  const clock: Clock = {
    now: () => {
      reads += 1;
      return 0;
    },
    sleep: async () => undefined,
  };
  return { clock, reads: () => reads };
};

test("a CLI without a hook reads no clock for it", async () => {
  const counting = countingClock();
  const cli = createCli({ name: "x", version: "1.2.3", commands });
  const r = await cli.run(["--version"], { clock: counting.clock });
  expect([r.exitCode, counting.reads()]).toEqual([0, 0]);
});

test("a CLI without a hook adds no abort listener of its own: only the call's cancellation listens while a command runs", async () => {
  const signal = new AbortController().signal;
  let listening = 0;
  const cli = createCli({
    name: "x",
    version: "1.2.3",
    commands: {
      look: defineCommand({
        description: "Count the listeners.",
        input: z.object({}),
        examples: [{ input: {} }],
        run: () => {
          listening = getEventListeners(signal, "abort").length;
          return null;
        },
      }),
    },
  });
  await cli.run(["look"], { signal });
  expect(listening).toBe(1);
});

const microtasksUntilTheCommandRuns = async (resourceCount: number): Promise<number> => {
  const MAX_MICROTASKS = 64;
  const uses = Object.fromEntries(
    Array.from({ length: resourceCount }, (_, i) => [`r${i}`, defineResource({ create: () => i })]),
  );
  for (let n = 0; n <= MAX_MICROTASKS; n++) {
    const cli = createCli({
      name: "x",
      version: "1.2.3",
      commands: {
        get: defineCommand({
          description: "Get one.",
          input: z.object({}),
          uses,
          examples: [{ input: {} }],
          run: () => ({ id: 1 }),
        }),
      },
    });
    const cancel = new AbortController();
    const call = cli.run(["get"], { signal: cancel.signal });
    for (let i = 0; i < n; i++) await Promise.resolve();
    cancel.abort("SIGTERM");
    if ((await call).exitCode === 0) return n;
  }
  throw new Error(`The command did not run within ${MAX_MICROTASKS} microtasks.`);
};

test("without a hook, each synchronous Resource create delays the command by one microtask, as an await does", async () => {
  const none = await microtasksUntilTheCommandRuns(0);
  expect(await microtasksUntilTheCommandRuns(1)).toBe(none + 1);
  expect(await microtasksUntilTheCommandRuns(2)).toBe(none + 2);
});

test("a hook that rejects after its grace is logged as failing and as overrunning", async () => {
  const r = await cliWith(async () => {
    await Promise.resolve();
    time.advance(RUN_END_GRACE_MS + 100);
    throw new Error("late");
  }).run(MILK, { clock: time.clock });
  expect(r.exitCode).toBe(0);
  expect(r.stderr.split("\n")).toEqual([
    "onRunEnd failed: late",
    `onRunEnd did not end within ${RUN_END_GRACE_MS} ms; moving on.`,
  ]);
});

test("a hook that blocks past its grace and returns a rejected promise is logged as failing and as overrunning", async () => {
  const r = await cliWith(() => {
    time.advance(RUN_END_GRACE_MS + 100);
    return Promise.reject(new Error("late"));
  }).run(MILK, { clock: time.clock });
  expect(r.exitCode).toBe(0);
  expect(r.stderr.split("\n")).toEqual([
    "onRunEnd failed: late",
    `onRunEnd did not end within ${RUN_END_GRACE_MS} ms; moving on.`,
  ]);
});

test("durationMs runs until the hook is called, finding the config folder included", async () => {
  const FIND_MS = 7;
  let atCall: number | undefined;
  let run: RunEnd | undefined;
  const env = {
    get XDG_CONFIG_HOME() {
      time.advance(FIND_MS);
      return "/cfg";
    },
  };
  await cliWith((seen, ctx) => {
    run = seen;
    atCall = ctx.clock.now();
  }).run(MILK, { clock: time.clock, env });
  expect(run && run.startedAt + run.durationMs).toBe(atCall);
});

test("a run whose --dry-run was parsed before a usage failure reports dryRun", async () => {
  const { end } = await outcomeOf(["todo", "clear", "--dry-run", "--bogus"]);
  expect(end).toMatchObject({
    command: ["todo", "clear"],
    outcome: { kind: "error", code: "UNKNOWN_FLAG" },
    dryRun: true,
  });
});

const createCliUsing = (create: () => unknown) =>
  createCli({
    name: "x",
    version: "1.2.3",
    commands: {
      get: defineCommand({
        description: "Get one.",
        input: z.object({}),
        uses: { made: defineResource({ create }) },
        examples: [{ input: {} }],
        run: () => ({ id: 1 }),
      }),
    },
  });

test("a Resource whose create returns a thenable has its then called once", async () => {
  let thens = 0;
  const r = await createCliUsing(() => ({
    // oxlint-disable-next-line unicorn/no-thenable -- the case under test is a create that returns a thenable
    then: (resolve: (value: string) => void) => {
      thens += 1;
      resolve("made");
    },
  })).run(["get"]);
  expect([r.exitCode, thens]).toEqual([0, 1]);
});

test("a Resource whose create rejects with a Promise subclass fails the call as INTERNAL", async () => {
  class Deferred<T> extends Promise<T> {}
  const r = await createCliUsing(() => Deferred.reject(new Error("no connection"))).run(["get"]);
  expect(r.error?.code).toBe("INTERNAL");
});

test.each([
  [["--dry-run", "--bogus", "--dry-run=false"], true],
  [["--bogus", "--dry-run"], false],
])(
  "dryRun is what the parser read before it stopped: clear %j reports %s",
  async (words, dryRun) => {
    const { end } = await outcomeOf(["todo", "clear", ...words]);
    expect(end).toMatchObject({ outcome: { kind: "error", code: "UNKNOWN_FLAG" }, dryRun });
  },
);

test("a config folder that cannot be found is logged as the hook's failure when it reads ctx.configDir, and the result kept", async () => {
  let reached = false;
  const env = {
    get XDG_CONFIG_HOME(): string {
      throw new Error("no config home");
    },
  };
  const r = await cliWith((_run, ctx) => {
    ctx.log(ctx.configDir);
    reached = true;
  }).run(["--help"], { env });
  expect([r.exitCode, reached]).toEqual([0, false]);
  expect(r.stdout).toContain("Usage");
  expect(r.stderr).toBe("onRunEnd failed: no config home");
});
