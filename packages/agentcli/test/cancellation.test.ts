import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import {
  type Clock,
  createCli,
  defineCommand,
  defineResource,
  type Resource,
} from "../src/index.ts";

const ABORT_GRACE_MS = 2000;
const DISPOSE_GRACE_MS = 2000;
const API = "https://api.example.com";

afterEach(() => {
  vi.useRealTimers();
});

/** A server that never answers: the request rejects with the abort reason once its signal fires, as undici does. */
function hanging() {
  let sent: () => void = () => undefined;
  const reached = new Promise<void>((resolve) => {
    sent = resolve;
  });
  const server: typeof fetch = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener("abort", () => reject(signal.reason));
      sent();
    });
  return { server, reached };
}

const send = defineCommand({
  description: "Send a request.",
  input: z.object({ method: z.string().describe("HTTP method") }),
  positionals: ["method"],
  examples: [{ input: { method: "GET" } }],
  async run(input, ctx) {
    return (await ctx.fetch(`${API}/items`, { method: input.method })).status;
  },
});

test.each([
  ["GET", "UNAVAILABLE", 4],
  ["POST", "UNANSWERED", 1],
])(
  "a %s cancelled in flight fails %s and ends stderr with its Error Line",
  async (method, code, exitCode) => {
    const cli = createCli({ name: "x", version: "1.0.0", commands: { send } });
    const { server, reached } = hanging();
    const cancel = new AbortController();
    const call = cli.run(["send", method], { fetch: server, signal: cancel.signal });
    await reached;
    cancel.abort("SIGTERM");
    const r = await call;
    expect([r.exitCode, r.error?.code]).toEqual([exitCode, code]);
    expect(r.error?.message).toBe(`${method} ${API}/items was cancelled before it answered.`);
    expect(r.stderr.split("\n").at(-1)?.startsWith(`{"error":{"code":"${code}"`)).toBe(true);
  },
);

/** A command that never ends and ignores its signal, using a resource that records its dispose. */
function stuck(events: string[]) {
  let started: () => void = () => undefined;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const conn = defineResource({
    create: () => "conn",
    dispose: () => {
      events.push("dispose");
    },
  });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      wait: defineCommand({
        description: "Wait forever.",
        input: z.object({}),
        uses: { conn },
        examples: [{ input: {} }],
        run: () => {
          started();
          return new Promise<never>(() => undefined);
        },
      }),
    },
  });
  return { cli, running };
}

test.each([
  ["SIGTERM", 143],
  ["SIGINT", 130],
])(
  "a command ignoring %s exits %i after the grace, with no Error Line, its resources disposed",
  async (signal, exitCode) => {
    vi.useFakeTimers();
    const events: string[] = [];
    const { cli, running } = stuck(events);
    const cancel = new AbortController();
    const call = cli.run(["wait"], { signal: cancel.signal });
    await running;
    cancel.abort(signal);
    await vi.advanceTimersByTimeAsync(ABORT_GRACE_MS - 1);
    expect(events).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    const r = await call;
    expect(r).toMatchObject({ exitCode, stdout: "", stderr: "" });
    expect(r.error).toBeUndefined();
    expect(events).toEqual(["dispose"]);
  },
);

test("a signal during the first of two creates starts no second create and disposes the first", async () => {
  const events: string[] = [];
  const cancel = new AbortController();
  const first = defineResource({
    create: async (ctx) => {
      events.push("create first");
      cancel.abort("SIGINT");
      events.push(`signal aborted: ${ctx.signal.aborted}`);
      return 1;
    },
    dispose: () => {
      events.push("dispose first");
    },
  });
  const second = defineResource({
    create: () => {
      events.push("create second");
      return 2;
    },
  });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      go: defineCommand({
        description: "Use both.",
        input: z.object({}),
        uses: { first, second },
        examples: [{ input: {} }],
        run: () => {
          events.push("run");
          return null;
        },
      }),
    },
  });
  const r = await cli.run(["go"], { signal: cancel.signal });
  expect([r.exitCode, r.stderr]).toEqual([130, ""]);
  expect(events).toEqual(["create first", "signal aborted: true", "dispose first"]);
});

test("a call cancelled before it starts creates nothing and runs nothing", async () => {
  const events: string[] = [];
  const conn = defineResource({
    create: () => {
      events.push("create");
      return null;
    },
  });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      go: defineCommand({
        description: "Go.",
        input: z.object({}),
        uses: { conn },
        examples: [{ input: {} }],
        run: () => {
          events.push("run");
          return null;
        },
      }),
    },
  });
  const r = await cli.run(["go"], { signal: AbortSignal.abort("SIGTERM") });
  expect([r.exitCode, r.stderr]).toEqual([143, ""]);
  expect(events).toEqual([]);
});

test("a command that ends on its own within the grace keeps its outcome", async () => {
  const cancel = new AbortController();
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      go: defineCommand({
        description: "Stop when told.",
        input: z.object({}),
        examples: [{ input: {} }],
        run: (_input, ctx) => {
          cancel.abort("SIGINT");
          return { stopped: ctx.signal.aborted };
        },
      }),
    },
  });
  expect(await cli.run(["go"], { signal: cancel.signal })).toMatchObject({
    exitCode: 0,
    data: { stopped: true },
  });
});

test("a create that settles after the dispose grace is disposed all the same, and its logs never follow the call's end", async () => {
  vi.useFakeTimers();
  const events: string[] = [];
  let finish: (value: string) => void = () => undefined;
  let creating: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    creating = resolve;
  });
  const slow = defineResource({
    create: () => {
      creating();
      return new Promise<string>((resolve) => {
        finish = resolve;
      });
    },
    dispose: (value, { log }) => {
      events.push(`dispose ${value}`);
      log("disposed late");
    },
  });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      go: defineCommand({
        description: "Go.",
        input: z.object({}),
        uses: { slow },
        examples: [{ input: {} }],
        run: () => null,
      }),
    },
  });
  const cancel = new AbortController();
  const call = cli.run(["go"], { signal: cancel.signal });
  await started;
  cancel.abort("SIGTERM");
  await vi.advanceTimersByTimeAsync(ABORT_GRACE_MS + DISPOSE_GRACE_MS);
  const r = await call;
  expect([r.exitCode, r.stderr]).toEqual([
    143,
    'Resource "slow" was not disposed within 2000 ms; moving on.',
  ]);
  finish("conn");
  await vi.runAllTimersAsync();
  expect(events).toEqual(["dispose conn"]);
});

/** A write command whose plan settles only when the test says, recording what runs after it. */
function heldPlan(events: string[]) {
  let resolvePlan: () => void = () => undefined;
  let planning: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    planning = resolve;
  });
  const conn = defineResource({
    create: () => "conn",
    dispose: () => {
      events.push("dispose");
    },
  });
  const status = defineCommand({
    description: "Show.",
    input: z.object({ id: z.string().describe("Id") }),
    output: z.string(),
    job: { done: () => true },
    examples: [{ input: { id: "d7" } }],
    run: () => {
      events.push("check");
      return "done";
    },
  });
  const plan = () => {
    planning();
    return new Promise<{ readonly id: string }>((resolve) => {
      resolvePlan = () => resolve({ id: "d7" });
    });
  };
  const save = defineCommand({
    description: "Save.",
    input: z.object({}),
    effect: "write",
    output: z.null(),
    uses: { conn },
    examples: [{ input: {} }],
    plan,
    apply: () => {
      events.push("apply");
      return null;
    },
  });
  const start = defineCommand({
    description: "Start.",
    input: z.object({}),
    effect: "write",
    job: { resume: status },
    uses: { conn },
    examples: [{ input: {} }],
    plan,
    apply: (changes, ctx) => {
      events.push("apply");
      return ctx.resume({ id: changes.id });
    },
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { save, start, status } });
  return { cli, started, resolve: () => resolvePlan() };
}

test.each(["save", "start"])(
  "a plan that settles after the grace never reaches %s's apply",
  async (name) => {
    vi.useFakeTimers();
    const events: string[] = [];
    const held = heldPlan(events);
    const cancel = new AbortController();
    const call = held.cli.run([name], { signal: cancel.signal });
    await held.started;
    cancel.abort("SIGINT");
    await vi.advanceTimersByTimeAsync(ABORT_GRACE_MS);
    expect((await call).exitCode).toBe(130);
    held.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual(["dispose"]);
  },
);

test.each(["save", "start"])(
  "a plan that settles within the grace after a signal does not start %s's apply",
  async (name) => {
    const events: string[] = [];
    const held = heldPlan(events);
    const cancel = new AbortController();
    const call = held.cli.run([name], { signal: cancel.signal });
    await held.started;
    cancel.abort("SIGTERM");
    held.resolve();
    const r = await call;
    expect([r.exitCode, r.stderr]).toEqual([143, ""]);
    expect(events).toEqual(["dispose"]);
  },
);

test("a signal while a dry run's Command Line is checked creates no resource and starts no plan", async () => {
  const cancel = new AbortController();
  const events: string[] = [];
  let parsed = 0;
  const conn = defineResource({
    create: () => {
      events.push("create");
      return "conn";
    },
    dispose: () => {
      events.push("dispose");
    },
  });
  const save = defineCommand({
    description: "Save.",
    input: z.object({
      name: z
        .string()
        .transform((name) => {
          parsed += 1;
          // The first parse reads the call's input; the next checks its Command Line.
          if (parsed === 2) cancel.abort("SIGTERM");
          return name;
        })
        .describe("Name"),
    }),
    effect: "write",
    output: z.null(),
    uses: { conn },
    examples: [{ input: { name: "a" } }],
    plan: () => {
      events.push("plan");
      return {};
    },
    apply: () => null,
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { save } });
  const r = await cli.run(["save", "--name", "a", "--dry-run"], { signal: cancel.signal });
  expect([r.exitCode, r.stderr]).toEqual([143, ""]);
  expect(events).toEqual([]);
});

function slowToDispose(
  name: string,
  ms: number,
  events: string[],
  uses: Record<string, Resource> = {},
): Resource {
  return defineResource({
    uses,
    create: () => name,
    dispose: async () => {
      events.push(`start ${name} at ${Date.now()}`);
      await new Promise((resolve) => setTimeout(resolve, ms));
      events.push(`end ${name} at ${Date.now()}`);
    },
  });
}

function stuckUsing(uses: Record<string, Resource>) {
  let started: () => void = () => undefined;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      wait: defineCommand({
        description: "Wait forever.",
        input: z.object({}),
        uses,
        examples: [{ input: {} }],
        run: () => {
          started();
          return new Promise<never>(() => undefined);
        },
      }),
    },
  });
  return { cli, running };
}

async function cancelledAt(uses: Record<string, Resource>, events: string[]) {
  vi.useFakeTimers({ now: 0 });
  const { cli, running } = stuckUsing(uses);
  const cancel = new AbortController();
  const call = cli.run(["wait"], { signal: cancel.signal });
  await running;
  cancel.abort("SIGTERM");
  events.push(`signal at ${Date.now()}`);
  return { call };
}

test("independent disposes of 1.5 s each run together, so the call exits 143 within one dispose grace", async () => {
  const events: string[] = [];
  const uses = {
    a: slowToDispose("a", 1500, events),
    b: slowToDispose("b", 1500, events),
    c: slowToDispose("c", 1500, events),
  };
  const { call } = await cancelledAt(uses, events);
  let ended = false;
  void call.then(() => {
    ended = true;
  });
  await vi.advanceTimersByTimeAsync(ABORT_GRACE_MS + 1500);
  expect(ended).toBe(true);
  const r = await call;
  expect([r.exitCode, r.stderr]).toEqual([143, ""]);
  expect(events.filter((e) => e.startsWith("end")).toSorted()).toEqual([
    "end a at 3500",
    "end b at 3500",
    "end c at 3500",
  ]);
});

test("a resource another uses is disposed once its user's dispose ends, within the same grace", async () => {
  const events: string[] = [];
  const db = slowToDispose("db", 500, events);
  const repo = slowToDispose("repo", 1000, events, { db });
  const cache = slowToDispose("cache", 1600, events);
  const { call } = await cancelledAt({ repo, cache }, events);
  await vi.advanceTimersByTimeAsync(ABORT_GRACE_MS + DISPOSE_GRACE_MS);
  const r = await call;
  expect([r.exitCode, r.stderr]).toEqual([143, ""]);
  expect(events.filter((e) => /(repo|db) /.test(e))).toEqual([
    "start repo at 2000",
    "end repo at 3000",
    "start db at 3000",
    "end db at 3500",
  ]);
  expect(events).toContain("end cache at 3600");
});

test("a resource whose create ends within the dispose grace is disposed in it, before the resource it uses", async () => {
  vi.useFakeTimers({ now: 0 });
  const events: string[] = [];
  const db = slowToDispose("db", 100, events);
  let creating: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    creating = resolve;
  });
  const repo = defineResource({
    uses: { db },
    create: async () => {
      creating();
      await new Promise((resolve) => setTimeout(resolve, ABORT_GRACE_MS + 500));
      return "repo";
    },
    dispose: async () => {
      events.push(`start repo at ${Date.now()}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
      events.push(`end repo at ${Date.now()}`);
    },
  });
  const { cli } = stuckUsing({ repo });
  const cancel = new AbortController();
  const call = cli.run(["wait"], { signal: cancel.signal });
  await started;
  cancel.abort("SIGTERM");
  await vi.advanceTimersByTimeAsync(ABORT_GRACE_MS + DISPOSE_GRACE_MS);
  const r = await call;
  expect([r.exitCode, r.stderr]).toEqual([143, ""]);
  expect(events).toEqual([
    "start repo at 2500",
    "end repo at 3000",
    "start db at 3000",
    "end db at 3100",
  ]);
});

function findWith(repo: Resource) {
  return createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      find: defineCommand({
        description: "Find.",
        input: z.object({}),
        uses: { repo },
        examples: [{ input: {} }],
        run: () => "found",
      }),
    },
  });
}

test("once the shared dispose grace runs out, the call moves on, naming each resource not disposed", async () => {
  vi.useFakeTimers({ now: 0 });
  const events: string[] = [];
  const db = slowToDispose("db", 100, events);
  const repo = defineResource({
    uses: { db },
    create: () => "repo",
    dispose: () => new Promise<void>(() => undefined),
  });
  const call = findWith(repo).run(["find"]);
  await vi.advanceTimersByTimeAsync(DISPOSE_GRACE_MS);
  const r = await call;
  expect([r.exitCode, r.data]).toEqual([0, "found"]);
  expect(r.stderr.split("\n")).toEqual([
    'Resource "repo" was not disposed within 2000 ms; moving on.',
    'Resource "repo.db" was not disposed within 2000 ms; moving on.',
  ]);
  await vi.runAllTimersAsync();
  expect(events).toEqual([]);
});

test("a dispose that blocks the event loop past the grace starts no dispose after it", async () => {
  let now = 0;
  const clock: Clock = {
    now: () => now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
  const events: string[] = [];
  const db = defineResource({
    create: () => "db",
    dispose: () => {
      events.push("dispose db");
    },
  });
  const repo = defineResource({
    uses: { db },
    create: () => "repo",
    dispose: () => {
      now += DISPOSE_GRACE_MS + 200;
      events.push("dispose repo");
    },
  });
  const r = await findWith(repo).run(["find"], { clock });
  expect([r.exitCode, r.data]).toEqual([0, "found"]);
  expect(events).toEqual(["dispose repo"]);
  expect(r.stderr).toBe('Resource "repo.db" was not disposed within 2000 ms; moving on.');
});

test("a create still running at the grace, of a resource with no dispose, is not waited for", async () => {
  vi.useFakeTimers();
  let creating: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    creating = resolve;
  });
  const conn = defineResource({
    create: () => {
      creating();
      return new Promise<never>(() => undefined);
    },
  });
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      go: defineCommand({
        description: "Go.",
        input: z.object({}),
        uses: { conn },
        examples: [{ input: {} }],
        run: () => null,
      }),
    },
  });
  const cancel = new AbortController();
  let ended = false;
  const call = cli.run(["go"], { signal: cancel.signal }).finally(() => {
    ended = true;
  });
  await started;
  cancel.abort("SIGTERM");
  await vi.advanceTimersByTimeAsync(ABORT_GRACE_MS);
  expect(ended).toBe(true);
  const r = await call;
  expect([r.exitCode, r.stderr]).toEqual([143, ""]);
});
