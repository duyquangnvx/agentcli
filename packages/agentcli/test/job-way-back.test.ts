import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { BUG_HINT } from "../src/errors.ts";
import { CliError, type Clock, createCli, defineCommand } from "../src/index.ts";

// Once a write job's apply has returned ctx.resume, every way the call ends leads back to the job.

afterEach(() => {
  vi.useRealTimers();
});

/** A clock whose sleeps pass at once. */
function fakeClock(): Clock {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
  };
}

/** A write job `start` whose status command `status` is built from `status`'s parts, and a check that never finishes unless `done`. */
function startsJob<O extends z.ZodType>(parts: {
  readonly output: O;
  readonly run: (
    input: { id: string },
    ctx: { signal: AbortSignal },
  ) => z.input<O> | Promise<z.input<O>>;
  readonly render?: (data: z.output<O>) => string;
}) {
  const status = defineCommand({
    description: "Show.",
    input: z.object({ id: z.string().describe("Id") }),
    output: parts.output,
    errors: { BUSY: { exit: "retryable", description: "Busy." } },
    job: { done: () => false },
    examples: [{ input: { id: "d7" } }],
    run: (input, ctx) => parts.run(input, ctx),
    ...(parts.render ? { render: parts.render } : {}),
  });
  const start = defineCommand({
    description: "Start.",
    input: z.object({}),
    effect: "write",
    job: { resume: status },
    examples: [{ input: {} }],
    plan: () => ({}),
    apply: (_changes, ctx) => ctx.resume({ id: "d7" }),
  });
  return createCli({ name: "x", version: "1.0.0", commands: { start, status } });
}

const BACK = "The job was started; check on it with: x status --id d7";

test("after apply started the job, data JSON cannot hold fails with the way back, never retryable", async () => {
  const clock = fakeClock();
  const cli = startsJob({ output: z.object({ n: z.bigint() }), run: () => ({ n: 1n }) });
  const r = await cli.run(["start", "--wait", "0"], { clock });
  expect(r.exitCode).toBe(1);
  expect(r.error).toMatchObject({
    code: "OUTPUT_INVALID",
    retryable: false,
    hint: `This is a bug in the CLI, not in how it was called. ${BACK}`,
  });
});

test("after apply started the job, a retryable error thrown by render exits 1 with the way back", async () => {
  const clock = fakeClock();
  const cli = startsJob({
    output: z.string(),
    run: () => "running",
    render: () => {
      throw new CliError("BUSY", "Busy rendering.");
    },
  });
  const r = await cli.run(["start", "--wait", "0"], { clock, isTTY: true });
  expect(r.exitCode).toBe(1);
  expect(r.stderr).toBe(`error [BUSY]: Busy rendering.\n  hint: ${BACK}`);
});

test("after apply started the job, a check ignoring the signal past the grace ends 143 with an Error Line naming the status command", async () => {
  vi.useFakeTimers();
  let reached: () => void = () => undefined;
  const checking = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const cli = startsJob({
    output: z.string(),
    run: () => {
      reached();
      return new Promise<never>(() => undefined);
    },
  });
  const cancel = new AbortController();
  const call = cli.run(["start"], { signal: cancel.signal });
  await checking;
  cancel.abort("SIGTERM");
  await vi.advanceTimersByTimeAsync(2000);
  const r = await call;
  expect([r.exitCode, r.stdout]).toEqual([143, ""]);
  expect(r.error).toEqual({
    code: "CANCELLED",
    message: '"x start" was cancelled by SIGTERM after it started a job.',
    hint: BACK,
    retryable: false,
  });
  expect(r.stderr.split("\n").at(-1)).toMatch(/^\{"error":\{"code":"CANCELLED"/);
});

test("after apply started the job, the Cancel Grace running out on a TTY still ends with the way back", async () => {
  vi.useFakeTimers();
  let reached: () => void = () => undefined;
  const checking = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const cli = startsJob({
    output: z.string(),
    run: () => {
      reached();
      return new Promise<never>(() => undefined);
    },
  });
  const cancel = new AbortController();
  const call = cli.run(["start"], { signal: cancel.signal, isTTY: true });
  await checking;
  cancel.abort("SIGINT");
  await vi.advanceTimersByTimeAsync(2000);
  const r = await call;
  expect([r.exitCode, r.stdout]).toEqual([130, ""]);
  expect(r.stderr).toBe(
    `error [CANCELLED]: "x start" was cancelled by SIGINT after it started a job.\n  hint: ${BACK}`,
  );
});

test("a write job's status run never sees wait", async () => {
  const clock = fakeClock();
  const seen: unknown[] = [];
  const cli = startsJob({
    output: z.string(),
    run: (input) => {
      seen.push(input);
      return "running";
    },
  });
  await cli.run(["start", "--wait", "0"], { clock });
  expect(seen).toEqual([{ id: "d7" }]);
});

// The @ts-expect-error lines are the assertions: typecheck fails if one stops being an error.
test("only ctx.resume makes what a write job's apply returns", () => {
  const status = defineCommand({
    description: "Show.",
    input: z.object({ id: z.string().describe("Id") }),
    output: z.string(),
    job: { done: () => true },
    examples: [{ input: { id: "d1" } }],
    run: () => "done",
  });
  const base = {
    description: "Start.",
    input: z.object({}),
    effect: "write",
    examples: [{ input: {} }],
    job: { resume: status },
    plan: () => ({}),
  } as const;
  defineCommand({ ...base, apply: (_changes, ctx) => ctx.resume({ id: "d7" }) });
  // No overload fits, and each fails at a different property, so TypeScript reports the call.
  // @ts-expect-error a look-alike of ctx.resume's result is not one
  defineCommand({ ...base, apply: () => ({ input: { misspelled: "d7" } }) });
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
  expect(r.exitCode).toBe(1);
  expect(r.error).toEqual({
    code: "OUTPUT_INVALID",
    message:
      '"x start" started a job, but the status call it resumes with fails the input schema: id: Too small: expected string to have >=2 characters',
    hint: `${BUG_HINT} The job was started; check on it with "x status" and the input in details.job.`,
    details: { job: { command: "x status", input: { id: "a" } } },
    retryable: false,
  });
});

test("an apply that starts the job after a signal runs no check and ends with the way back", async () => {
  const cancel = new AbortController();
  const checks: string[] = [];
  const status = defineCommand({
    description: "Show.",
    input: z.object({ id: z.string().describe("Id") }),
    output: z.string(),
    job: { done: () => true },
    examples: [{ input: { id: "d7" } }],
    run: () => {
      checks.push("check");
      return "done";
    },
  });
  const start = defineCommand({
    description: "Start.",
    input: z.object({}),
    effect: "write",
    job: { resume: status },
    examples: [{ input: {} }],
    plan: () => ({}),
    apply: (_changes, ctx) => {
      cancel.abort("SIGINT");
      return ctx.resume({ id: "d7" });
    },
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { start, status } });
  const r = await cli.run(["start"], { signal: cancel.signal });
  expect(checks).toEqual([]);
  expect(r.exitCode).toBe(130);
  expect(r.error).toMatchObject({ code: "CANCELLED", hint: BACK });
});

test("a status input that throws on the resumed input still leads back to the job", async () => {
  const status = defineCommand({
    description: "Show.",
    input: z.object({
      id: z
        .string()
        .transform((id) => {
          if (id === "boom") throw new Error("cannot read this id");
          return id;
        })
        .describe("Id"),
    }),
    output: z.string(),
    job: { done: () => true },
    examples: [{ input: { id: "d7" } }],
    run: () => "done",
  });
  const start = defineCommand({
    description: "Start.",
    input: z.object({}),
    effect: "write",
    job: { resume: status },
    examples: [{ input: {} }],
    plan: () => ({}),
    apply: (_changes, ctx) => ctx.resume({ id: "boom" }),
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { start, status } });
  const r = await cli.run(["start"]);
  expect(r.exitCode).toBe(1);
  expect(r.error).toMatchObject({
    hint: expect.stringContaining('check on it with "x status" and the input in details.job'),
    details: { job: { command: "x status", input: { id: "boom" } } },
    retryable: false,
  });
});

test.each([1, 2, 3, 4, 5])(
  "a signal during the status input's parse number %i after apply starts no check",
  async (at) => {
    const cancel = new AbortController();
    const checks: string[] = [];
    let applied = false;
    let parses = 0;
    const status = defineCommand({
      description: "Show.",
      input: z.object({
        id: z
          .string()
          .transform((id) => {
            if (applied && ++parses === at) cancel.abort("SIGINT");
            return id;
          })
          .describe("Id"),
      }),
      output: z.string(),
      job: { done: () => true },
      examples: [{ input: { id: "d7" } }],
      run: () => {
        checks.push("check");
        return "done";
      },
    });
    const start = defineCommand({
      description: "Start.",
      input: z.object({}),
      effect: "write",
      job: { resume: status },
      examples: [{ input: {} }],
      plan: () => ({}),
      apply: (_changes, ctx) => {
        applied = true;
        return ctx.resume({ id: "d7" });
      },
    });
    const cli = createCli({ name: "x", version: "1.0.0", commands: { start, status } });
    const r = await cli.run(["start"], { signal: cancel.signal });
    expect(cancel.signal.aborted).toBe(true);
    expect(checks).toEqual([]);
    expect([r.exitCode, r.error?.code]).toEqual([130, "CANCELLED"]);
  },
);

test("a status command rejecting ctx.resume's input fails with the way back as its hint and no usage line", async () => {
  const status = defineCommand({
    description: "Show.",
    input: z.object({ id: z.string().describe("Id") }),
    output: z.string(),
    errors: { UNKNOWN_ID: { exit: "usage", description: "No job has that id." } },
    job: { done: () => true },
    examples: [{ input: { id: "d7" } }],
    run: () => {
      throw new CliError("UNKNOWN_ID", "No job d7.");
    },
  });
  const start = defineCommand({
    description: "Start.",
    input: z.object({}),
    effect: "write",
    job: { resume: status },
    examples: [{ input: {} }],
    plan: () => ({}),
    apply: (_changes, ctx) => ctx.resume({ id: "d7" }),
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { start, status } });
  const r = await cli.run(["start"]);
  expect(r.exitCode).toBe(2);
  expect(r.error).toEqual({
    code: "UNKNOWN_ID",
    message: "No job d7.",
    hint: BACK,
    retryable: false,
  });
});
