import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { type Clock, createCli, defineCommand, defineResource } from "../src/index.ts";

const API = "https://api.example.com";

afterEach(() => {
  vi.useRealTimers();
});

/** A clock whose sleeps pass at once, recording each, so a 600 s wait runs instantly. */
function fakeClock() {
  let now = 0;
  const sleeps: number[] = [];
  const clock: Clock = {
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
  };
  return {
    clock,
    sleeps,
    /** Time passing outside a sleep, as a slow request takes it. */
    pass: (ms: number) => {
      now += ms;
    },
  };
}

const Deploy = z.object({ id: z.string(), state: z.enum(["running", "succeeded", "failed"]) });

/** A deploy server: each check of a deploy reports the next of `states`, then stays at the last. */
function server(states: readonly string[], onCheck: (check: number) => void = () => undefined) {
  const requests: string[] = [];
  let checks = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    requests.push(`${method} ${url.slice(API.length)}`);
    if (method === "POST") return Response.json({ id: "d7" });
    if (url.startsWith(`${API}/apps/`)) return Response.json({ app: url.split("/").at(-1) });
    onCheck(checks);
    const state = states[Math.min(checks++, states.length - 1)];
    return Response.json({ id: url.split("/").at(-1), state });
  };
  return { fetch, requests };
}

const TOKEN_ENV = z.object({ DEPLOY_TOKEN: z.string().describe("Token for the deploy API") });

/** The deploy API client, created once per call; `created` counts the calls that made one. */
function deploys() {
  const created = { count: 0 };
  const api = defineResource({
    env: TOKEN_ENV,
    errors: { DEPLOY_FAILED: { exit: "failure", description: "The deploy failed." } },
    create: (ctx) => {
      created.count++;
      return {
        get: async (path: string): Promise<unknown> => (await ctx.fetch(`${API}${path}`)).json(),
        post: async (path: string): Promise<unknown> =>
          (await ctx.fetch(`${API}${path}`, { method: "POST" })).json(),
      };
    },
  });

  const status = defineCommand({
    description: "Show a deploy, waiting until it finishes.",
    input: z.object({ id: z.string().describe("The deploy's id") }),
    output: Deploy,
    positionals: ["id"],
    uses: { api },
    job: { done: (deploy) => deploy.state !== "running" },
    examples: [{ input: { id: "d1" } }],
    async run({ id }, ctx) {
      const deploy = Deploy.parse(await ctx.api.get(`/deploys/${id}`));
      if (deploy.state === "failed") throw ctx.fail("DEPLOY_FAILED", `Deploy ${id} failed.`);
      return deploy;
    },
    render: (deploy) => `${deploy.id}: ${deploy.state}`,
  });

  const create = defineCommand({
    description: "Deploy an app, waiting until the deploy finishes.",
    input: z.object({ app: z.string().describe("The app to deploy") }),
    effect: "write",
    positionals: ["app"],
    errors: { NO_APP: { exit: "notFound", description: "No such app." } },
    job: { resume: status },
    examples: [{ input: { app: "web" } }],
    plan: async ({ app }) => ({ deploy: app }),
    apply: async (_changes, ctx) => {
      const { id } = z
        .object({ id: z.string() })
        .parse(await (await ctx.fetch(`${API}/deploys`, { method: "POST" })).json());
      return ctx.resume({ id });
    },
  });

  const cli = createCli({ name: "x", version: "1.0.0", commands: { deploy: { status, create } } });
  return { cli, created };
}

const env = { DEPLOY_TOKEN: "t0ken" };

test("a read job checks again with backoff until done, and prints the final status with no next", async () => {
  const { clock, sleeps } = fakeClock();
  const { fetch, requests } = server(["running", "running", "running", "succeeded"]);
  const r = await deploys().cli.run(["deploy", "status", "d1"], { fetch, clock, env });
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual({ id: "d1", state: "succeeded" });
  expect(r.next).toBeUndefined();
  expect(r.stderr).toBe("");
  expect(requests).toHaveLength(4);
  expect(sleeps).toEqual([1000, 2000, 4000]);
});

test("a job's resources are created once per call, not per check", async () => {
  const { clock } = fakeClock();
  const { fetch } = server(["running", "running", "succeeded"]);
  const { cli, created } = deploys();
  await cli.run(["deploy", "status", "d1"], { fetch, clock, env });
  expect(created.count).toBe(1);
  await cli.run(["deploy", "create", "web"], { fetch, clock, env });
  expect(created.count).toBe(2);
});

test("a write job's apply starts the job, and the call continues with its status command's checks", async () => {
  const { clock, sleeps } = fakeClock();
  const { fetch, requests } = server(["running", "succeeded"]);
  const r = await deploys().cli.run(["deploy", "create", "web"], { fetch, clock, env });
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual({ id: "d7", state: "succeeded" });
  expect(r.next).toBeUndefined();
  expect(requests).toEqual(["POST /deploys", "GET /deploys/d7", "GET /deploys/d7"]);
  expect(sleeps).toEqual([1000]);
});

test("--schema marks a Job Command with job.resume: its own path for a read job, its status command's for a write job", async () => {
  const { cli } = deploys();
  const status = await cli.run(["deploy", "status", "--schema"]);
  expect(status.data).toMatchObject({ job: { resume: "deploy status" } });
  const create = await cli.run(["deploy", "create", "--schema"]);
  expect(create.data).toMatchObject({ job: { resume: "deploy status" } });
  const root = await cli.run(["--schema"]);
  expect(JSON.stringify(root.data)).toContain('"job":{"resume":"deploy status"}');
});

test("help lists --wait with its default, and a write job's help and --schema list its status command's codes and env", async () => {
  const { cli } = deploys();
  const help = (await cli.run(["deploy", "create", "--help"])).stdout;
  expect(help).toContain(
    "--wait <number>  Seconds to wait for the job to finish before handing back next; 0 checks once (default: 600)",
  );
  expect(help).toContain("DEPLOY_FAILED");
  expect(help).toContain("DEPLOY_TOKEN");
  const schema = (await cli.run(["deploy", "create", "--schema"])).data;
  expect(schema).toMatchObject({
    input: { properties: { wait: { type: "integer", minimum: 0, maximum: 600, default: 600 } } },
    errors: { NO_APP: { exitCode: 3 }, DEPLOY_FAILED: { exitCode: 1 } },
    env: { required: ["DEPLOY_TOKEN"] },
  });
});

test("the wait counts from the call's start, backs off from 1 s doubling to 10 s, and clips the last sleep to the time left", async () => {
  const { clock, sleeps } = fakeClock();
  const { fetch, requests } = server(["running"]);
  const r = await deploys().cli.run(["deploy", "status", "d1"], { fetch, clock, env });
  expect(r.exitCode).toBe(0);
  expect(sleeps).toEqual([1000, 2000, 4000, 8000, ...Array(58).fill(10_000), 5000]);
  expect(requests).toHaveLength(64);
});

test("a wait that runs out prints the latest status, exit 0, with next naming the status command without --wait", async () => {
  const { clock } = fakeClock();
  const { fetch } = server(["running"]);
  const { cli } = deploys();
  const read = await cli.run(["deploy", "status", "d1", "--wait", "30", "--json"], {
    fetch,
    clock,
    env,
  });
  expect(read.exitCode).toBe(0);
  expect(read.data).toEqual({ id: "d1", state: "running" });
  expect(read.next).toEqual({ command: "x deploy status d1 --json" });
  expect(read.stderr).toBe('{"next":{"command":"x deploy status d1 --json"}}');
  const write = await cli.run(["deploy", "create", "web", "--wait", "30", "--fields", "state"], {
    fetch,
    clock,
    env,
  });
  expect(write.data).toEqual({ state: "running" });
  expect(write.next).toEqual({ command: "x deploy status d7 --fields state" });
});

test("--wait 0 is exactly one check and no sleep", async () => {
  const { clock, sleeps } = fakeClock();
  const { fetch, requests } = server(["running"]);
  const r = await deploys().cli.run(["deploy", "status", "d1", "--wait", "0"], {
    fetch,
    clock,
    env,
  });
  expect(r.next).toEqual({ command: "x deploy status d1" });
  expect([requests.length, sleeps]).toEqual([1, []]);
});

test("a write job's wait includes the time apply took", async () => {
  const { clock, sleeps, pass } = fakeClock();
  const { fetch } = server(["running"]);
  const slow: typeof globalThis.fetch = async (input, init) => {
    if (init?.method === "POST") pass(25_000);
    return fetch(input, init);
  };
  await deploys().cli.run(["deploy", "create", "web", "--wait", "30"], { fetch: slow, clock, env });
  expect(sleeps).toEqual([1000, 2000, 2000]);
});

test("--wait outside 0 to 600 or not an integer is a usage error", async () => {
  const { cli } = deploys();
  for (const wait of ["-1", "601", "1.5", "soon"]) {
    const r = await cli.run(["deploy", "status", "d1", "--wait", wait], { env });
    expect([r.exitCode, r.error?.code]).toEqual([2, "INVALID_INPUT"]);
  }
});

test("run never sees wait", async () => {
  const seen: unknown[] = [];
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      poll: defineCommand({
        description: "Poll.",
        input: z.object({ id: z.string().describe("Id") }),
        output: z.string(),
        job: { done: () => true },
        examples: [{ input: { id: "a" } }],
        run: (input) => {
          seen.push(input);
          return "ok";
        },
      }),
    },
  });
  await cli.run(["poll", "--id", "a", "--wait", "5"]);
  expect(seen).toEqual([{ id: "a" }]);
});

test("on a TTY a job still running prints its rendered status and still running: <command>", async () => {
  const { clock } = fakeClock();
  const { fetch } = server(["running"]);
  const r = await deploys().cli.run(["deploy", "status", "d1", "--wait", "0"], {
    fetch,
    clock,
    env,
    isTTY: true,
  });
  expect(r.stdout).toBe("d1: running");
  expect(r.stderr).toBe("still running: x deploy status d1");
});

test("root help's output contract names the job form of next", async () => {
  const help = (await deploys().cli.run(["--help"])).stdout;
  expect(help).toContain(
    'A list with more items, or a job still running when its wait ends, also writes {"next":{"command","cursor"?}}',
  );
});

test("a write job's dry run calls only plan: it never starts the job or checks it", async () => {
  const { clock } = fakeClock();
  const { fetch, requests } = server(["running"]);
  const r = await deploys().cli.run(["deploy", "create", "web", "--wait", "30", "--dry-run"], {
    fetch,
    clock,
    env,
  });
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual({ deploy: "web" });
  expect(r.dryRun).toEqual({ command: "x deploy create web --wait 30" });
  expect(requests).toEqual([]);
});

test("a variable only the status command needs fails the write job before apply starts the job", async () => {
  const { fetch, requests } = server(["running"]);
  const r = await deploys().cli.run(["deploy", "create", "web"], { fetch });
  expect([r.exitCode, r.error?.code]).toEqual([2, "MISSING_ENV"]);
  expect(requests).toEqual([]);
});

test("a failed job fails as the status command's declared error, with a hint naming the status command after apply", async () => {
  const { clock } = fakeClock();
  const { fetch } = server(["running", "failed"]);
  const { cli } = deploys();
  const read = await cli.run(["deploy", "status", "d1"], { fetch, clock, env });
  expect([read.exitCode, read.error?.code, read.error?.hint]).toEqual([
    1,
    "DEPLOY_FAILED",
    undefined,
  ]);
  const write = await deploys().cli.run(["deploy", "create", "web"], { fetch, clock, env });
  expect(write.exitCode).toBe(1);
  expect(write.error).toMatchObject({
    code: "DEPLOY_FAILED",
    message: "Deploy d7 failed.",
    hint: "The job was started; check on it with: x deploy status d7",
  });
  expect(write.stderr.split("\n").at(-1)).toMatch(/^\{"error":\{"code":"DEPLOY_FAILED"/);
});

test("a check the server turns away after apply is no longer retryable: re-running would start another job", async () => {
  const { clock } = fakeClock();
  const { fetch } = server(["running"]);
  const busy: typeof globalThis.fetch = async (input, init) =>
    String(input).includes("/deploys/")
      ? new Response("busy", { status: 503 })
      : fetch(input, init);
  const { cli } = deploys();
  const r = await cli.run(["deploy", "create", "web"], { fetch: busy, clock, env });
  expect(r.exitCode).toBe(1);
  expect(r.error).toMatchObject({
    code: "UNAVAILABLE",
    retryable: false,
    hint: "The job was started; check on it with: x deploy status d7",
  });
});

/** A clock whose sleep lasts until the call is cancelled, telling the test when it starts. */
function sleepingClock() {
  let sleeping: () => void = () => undefined;
  const asleep = new Promise<void>((resolve) => {
    sleeping = resolve;
  });
  const clock: Clock = {
    now: () => 0,
    sleep: (_ms, signal) =>
      new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => resolve(), { once: true });
        sleeping();
      }),
  };
  return { clock, asleep };
}

test.each(["SIGINT", "SIGTERM"])(
  "%s while waiting ends like a wait that ran out: the latest status, next, exit 0",
  async (signal) => {
    const { clock, asleep } = sleepingClock();
    const { fetch } = server(["running"]);
    const cancel = new AbortController();
    const call = deploys().cli.run(["deploy", "create", "web"], {
      fetch,
      clock,
      env,
      signal: cancel.signal,
    });
    await asleep;
    cancel.abort(signal);
    const r = await call;
    expect(r.exitCode).toBe(0);
    expect(r.data).toEqual({ id: "d7", state: "running" });
    expect(r.next).toEqual({ command: "x deploy status d7" });
  },
);

/** The server answers the first check, then never answers, rejecting with the abort reason as undici does. */
function hangsAfterFirst() {
  let reached: () => void = () => undefined;
  const second = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let checks = 0;
  const fetch: typeof globalThis.fetch = (_input, init) => {
    if (checks++ === 0) return Promise.resolve(Response.json({ id: "d1", state: "running" }));
    reached();
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      signal?.addEventListener("abort", () => reject(signal.reason));
    });
  };
  return { fetch, second };
}

test("a signal during a check abandons it and ends with the latest status seen and next", async () => {
  const { clock } = fakeClock();
  const { fetch, second } = hangsAfterFirst();
  const cancel = new AbortController();
  const call = deploys().cli.run(["deploy", "status", "d1"], {
    fetch,
    clock,
    env,
    signal: cancel.signal,
  });
  await second;
  cancel.abort("SIGTERM");
  const r = await call;
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual({ id: "d1", state: "running" });
  expect(r.next).toEqual({ command: "x deploy status d1" });
  expect(r.stderr).toBe('{"next":{"command":"x deploy status d1"}}');
});

test("a signal before any status was seen ends as the check's failure; after apply its hint names the status command", async () => {
  const { clock } = fakeClock();
  const { fetch } = server(["running"]);
  const cancel = new AbortController();
  const cancelled: typeof globalThis.fetch = (_input, init) => {
    cancel.abort("SIGINT");
    return Promise.reject(init?.signal?.reason);
  };
  const read = await deploys().cli.run(["deploy", "status", "d1"], {
    fetch: cancelled,
    clock,
    env,
    signal: cancel.signal,
  });
  expect([read.exitCode, read.error?.code]).toEqual([4, "UNAVAILABLE"]);
  expect(read.error?.hint).not.toMatch(/job was started/);

  const late = new AbortController();
  // As undici does, a request whose signal already fired is never sent.
  const startsThenCancelled: typeof globalThis.fetch = async (input, init) => {
    if (init?.signal?.aborted) throw init.signal.reason;
    const response = await fetch(input, init);
    if (init?.method === "POST") late.abort("SIGINT");
    return response;
  };
  const write = await deploys().cli.run(["deploy", "create", "web"], {
    fetch: startsThenCancelled,
    clock,
    env,
    signal: late.signal,
  });
  expect(write.exitCode).toBe(1);
  expect(write.error).toMatchObject({
    code: "UNAVAILABLE",
    hint: "The job was started; check on it with: x deploy status d7",
  });
});

const invalid = (...lines: string[]) =>
  new Error(["Invalid command definitions:", ...lines.map((line) => `  ${line}`)].join("\n"));

test("createCli reports a job that does not fit its command, and a resume that is not a read job in the tree", () => {
  // A JavaScript author, whom the types would stop: the definitions go through as untyped.
  const untyped = (definition: object) => defineCommand(definition as never);
  const input = z.object({ id: z.string().describe("id") });
  const examples = [{ input: { id: "a" } }];
  const plain = untyped({ description: "x", input, output: z.string(), examples, run: () => "" });
  const outside = untyped({
    description: "x",
    input,
    output: z.string(),
    job: { done: () => true },
    examples,
    run: () => "",
  });
  const write = { description: "x", input, effect: "write", examples, plan: () => ({}) };
  const commands = {
    listed: untyped({
      description: "x",
      input: z.object({}),
      output: z.array(z.string()),
      list: { limit: 5 },
      job: { done: () => true },
      examples: [{ input: {} }],
      run: () => [],
    }),
    resumes: untyped({ description: "x", input, job: { resume: plain }, examples, run: () => "" }),
    blind: untyped({ description: "x", input, job: { done: () => true }, examples, run: () => "" }),
    waits: untyped({
      description: "x",
      input: z.object({ wait: z.number().describe("w") }),
      output: z.string(),
      job: { done: () => true },
      examples: [{ input: { wait: 1 } }],
      run: () => "",
    }),
    plain,
    plainResume: untyped({ ...write, job: { resume: plain }, apply: () => null }),
    outsideResume: untyped({ ...write, job: { resume: outside }, apply: () => null }),
    doneWrite: untyped({
      ...write,
      output: z.string(),
      job: { done: () => true },
      apply: () => "",
    }),
    outputWrite: untyped({
      ...write,
      output: z.string(),
      job: { resume: plain },
      apply: () => null,
    }),
  };
  expect(() => createCli({ name: "x", version: "1.0.0", commands })).toThrow(
    invalid(
      "listed: A List Command cannot be a job; drop job or list.",
      "resumes: job: { resume } is for a write or destructive command that starts the job; a read job declares job: { done }.",
      "blind: A read job must declare output, the status run returns.",
      'waits: Input field "wait" is added by job; remove it from input.',
      "plainResume: job.resume must be a read job in this CLI, a command with job: { done }.",
      "outsideResume: job.resume must be a read job in this CLI, a command with job: { done }.",
      "doneWrite: A write job declares job: { resume: statusCommand }, the read job that reports on it, not done.",
      "outputWrite: A write job declares no output; its output is its status command's.",
      "outputWrite: job.resume must be a read job in this CLI, a command with job: { done }.",
    ),
  );
});

test("a destructive write job needs --confirm, and its dry run hands back the call with it", async () => {
  const { clock } = fakeClock();
  const { fetch, requests } = server(["succeeded"]);
  const { cli } = deploys();
  const status = defineCommand({
    description: "Show a rollback.",
    input: z.object({ id: z.string().describe("The deploy's id") }),
    output: Deploy,
    job: { done: (deploy) => deploy.state !== "running" },
    examples: [{ input: { id: "d1" } }],
    run: async ({ id }, ctx) =>
      Deploy.parse(await (await ctx.fetch(`${API}/deploys/${id}`)).json()),
  });
  const rollback = defineCommand({
    description: "Roll a deploy back.",
    input: z.object({ id: z.string().describe("The deploy to roll back") }),
    effect: "destructive",
    target: "id",
    positionals: ["id"],
    job: { resume: status },
    examples: [{ input: { id: "d1" } }],
    plan: ({ id }) => ({ rollback: id }),
    apply: async ({ rollback }, ctx) => {
      await ctx.fetch(`${API}/deploys`, { method: "POST" });
      return ctx.resume({ id: rollback });
    },
  });
  const destructive = createCli({ name: "x", version: "1.0.0", commands: { rollback, status } });
  const refused = await destructive.run(["rollback", "d1"], { fetch, clock });
  expect(refused.error?.code).toBe("CONFIRMATION_REQUIRED");
  const dry = await destructive.run(["rollback", "d1", "--dry-run"], { fetch, clock });
  expect(dry.dryRun).toEqual({ command: "x rollback d1 --confirm d1" });
  expect(requests).toEqual([]);
  const r = await destructive.run(["rollback", "d1", "--confirm", "d1"], { fetch, clock });
  expect(r.data).toEqual({ id: "d1", state: "succeeded" });
  expect(requests).toEqual(["POST /deploys", "GET /deploys/d1"]);
  expect(cli).toBeDefined();
});

test("a status call apply resumes with that its command rejects fails as OUTPUT_INVALID", async () => {
  const status = defineCommand({
    description: "Show.",
    input: z.object({ id: z.string().min(2).describe("Id") }),
    output: z.string(),
    job: { done: () => true },
    examples: [{ input: { id: "ab" } }],
    run: () => "done",
  });
  const start = defineCommand({
    description: "Start.",
    input: z.object({}),
    effect: "write",
    job: { resume: status },
    examples: [{ input: {} }],
    plan: () => ({}),
    apply: (_changes, ctx) => ctx.resume({ id: "a" }),
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { start, status } });
  const r = await cli.run(["start"]);
  expect([r.exitCode, r.error?.code]).toEqual([1, "OUTPUT_INVALID"]);
  expect(r.error?.message).toBe(
    '"x start" started a job, but the status call it resumes with fails the input schema: id: Too small: expected string to have >=2 characters',
  );
});

// The @ts-expect-error lines are the assertions: typecheck fails if one stops being an error.
test("ctx.resume is typed by the status command's input, exists only on a write job's apply, which must return it", () => {
  const status = defineCommand({
    description: "Show.",
    input: z.object({ id: z.string().describe("Id") }),
    output: Deploy,
    job: { done: (deploy) => deploy.state !== "running" },
    examples: [{ input: { id: "d1" } }],
    run: ({ id }) => ({ id, state: "running" as const }),
  });
  const base = {
    description: "Start.",
    input: z.object({ app: z.string().describe("App") }),
    effect: "write",
    examples: [{ input: { app: "web" } }],
  } as const;
  defineCommand({
    ...base,
    job: { resume: status },
    plan: ({ app }) => ({ app }),
    apply: ({ app }, ctx) => ctx.resume({ id: app }),
  });
  defineCommand({
    ...base,
    job: { resume: status },
    plan: () => ({}),
    // @ts-expect-error ctx.resume takes the status command's input
    apply: (_changes, ctx) => ctx.resume({ app: "web" }),
  });
  // No overload fits, and each fails at a different property, so TypeScript reports the call.
  // @ts-expect-error a write job's apply returns ctx.resume
  defineCommand({
    ...base,
    job: { resume: status },
    plan: () => ({}),
    apply: () => ({ id: "d1" }),
  });
  defineCommand({
    ...base,
    job: { resume: status },
    // @ts-expect-error a write job declares no output: its output is the status command's
    output: Deploy,
    plan: () => ({}),
    apply: (_changes, ctx) => ctx.resume({ id: "d1" }),
  });
  defineCommand({
    ...base,
    output: z.null(),
    plan: () => ({}),
    apply: (_changes, ctx) => {
      // @ts-expect-error ctx.resume exists only on a write job's apply
      ctx.resume({ id: "d1" });
      return null;
    },
  });
  defineCommand({
    ...base,
    job: { resume: status },
    plan: (_input, ctx) => {
      // @ts-expect-error plan has no ctx.resume
      ctx.resume({ id: "d1" });
      return {};
    },
    apply: (_changes, ctx) => ctx.resume({ id: "d1" }),
  });
  const write = defineCommand({ ...base, output: z.null(), plan: () => ({}), apply: () => null });
  // @ts-expect-error job.resume names a read command
  defineCommand({
    ...base,
    job: { resume: write },
    plan: () => ({}),
    apply: (_changes, ctx) => ctx.resume({ app: "web" }),
  });
  defineCommand({
    description: "Show.",
    input: z.object({ id: z.string().describe("Id") }),
    output: Deploy,
    // @ts-expect-error done takes the output's type
    job: { done: (deploy: { status: string }) => deploy.status === "done" },
    examples: [{ input: { id: "d1" } }],
    run: ({ id }: { id: string }) => ({ id, state: "running" as const }),
  });
});

test("on the system clock a wait leaves no timer or signal listener behind, whether it runs out or is cancelled", async () => {
  vi.useFakeTimers();
  const { fetch } = server(["running"]);
  const { cli } = deploys();
  const cancel = new AbortController();
  const listening = vi.spyOn(cancel.signal, "addEventListener");
  const leaving = vi.spyOn(cancel.signal, "removeEventListener");
  const ranOut = cli.run(["deploy", "status", "d1", "--wait", "5"], {
    fetch,
    env,
    signal: cancel.signal,
  });
  await vi.advanceTimersByTimeAsync(5000);
  expect((await ranOut).next).toEqual({ command: "x deploy status d1" });
  expect(vi.getTimerCount()).toBe(0);
  expect(leaving).toHaveBeenCalledTimes(listening.mock.calls.length);

  const cancelled = cli.run(["deploy", "status", "d1"], { fetch, env, signal: cancel.signal });
  await vi.advanceTimersByTimeAsync(1500);
  cancel.abort("SIGINT");
  expect((await cancelled).exitCode).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

test("a read job whose call no shell argument can carry fails as INVALID_INPUT rather than hand back a broken next", async () => {
  const { clock } = fakeClock();
  const { fetch } = server(["running"]);
  const r = await deploys().cli.run(["deploy", "status", "--input", "-", "--wait", "0"], {
    fetch,
    clock,
    env,
    stdin: '{"id":"d\\u0000"}',
  });
  expect([r.exitCode, r.error?.code]).toEqual([2, "INVALID_INPUT"]);
  expect(r.error?.message).toBe(
    "A job still running hands back its call as a Command Line, but this one does not survive its command line: --id holds a NUL character, which a shell argument cannot carry.",
  );
});
