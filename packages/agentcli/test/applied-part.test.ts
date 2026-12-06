import { afterEach, expect, expectTypeOf, test, vi } from "vitest";
import { z } from "zod";

import { CANCEL_GRACE_MS } from "../src/deadline.ts";
import { CliError, createCli, defineCommand } from "../src/index.ts";

afterEach(() => {
  vi.useRealTimers();
});

const URL_BASE = "https://api.example.com";
const RETRY_AT = "2026-10-21T07:28:00.000Z";

const Applied = z.object({ written: z.array(z.string()) });

const set = defineCommand({
  description: "Set translations in batches.",
  input: z.object({ batches: z.array(z.array(z.string())).describe("The keys, in batches") }),
  output: z.object({ written: z.number() }),
  applied: Applied,
  effect: "write",
  plan: ({ batches }) => batches,
  apply: async (batches, ctx) => {
    const written: string[] = [];
    for (const batch of batches) {
      await ctx.fetch(`${URL_BASE}/translations`, { method: "PUT", body: JSON.stringify(batch) });
      written.push(...batch);
      ctx.applied({ written: [...written] });
    }
    return { written: written.length };
  },
});

const cli = createCli({ name: "x", version: "1.0.0", commands: { set } });

function failingAfter(ok: number): typeof fetch {
  let answered = 0;
  return async () => {
    answered += 1;
    return answered <= ok
      ? new Response("{}", { status: 200 })
      : new Response("", {
          status: 503,
          headers: { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" },
        });
  };
}

const TWO_BATCHES = ["--batches", '[["a","b"],["c"]]'];

test("a write stopped by UNAVAILABLE on its second batch keeps the code, exit 4 and retryAt, and carries the first batch as applied", async () => {
  const r = await cli.run(["set", ...TWO_BATCHES], { fetch: failingAfter(1) });
  expect(r.exitCode).toBe(4);
  expect(r.error).toMatchObject({
    code: "UNAVAILABLE",
    retryable: true,
    details: { retryAt: RETRY_AT },
    applied: { written: ["a", "b"] },
  });
});

const SHORT = z.object({ done: z.number() });

function batched(
  fail: (step: number) => void,
  reported: (step: number) => unknown = (step) => ({ written: [`k${step}`] }),
) {
  const write = defineCommand({
    description: "Write two batches.",
    input: z.object({}),
    output: SHORT,
    applied: Applied,
    errors: { QUOTA_SPENT: { exit: "retryable", description: "The quota is spent." } },
    effect: "write",
    plan: () => [1, 2],
    apply: (steps, ctx) => {
      for (const step of steps) {
        fail(step);
        // @ts-expect-error a value from `reported` is not typed by the schema
        ctx.applied(reported(step));
      }
      return { done: steps.length };
    },
  });
  return createCli({ name: "x", version: "1.0.0", commands: { write } });
}

test("the hint keeps the failure's own and adds how to finish from applied", async () => {
  const r = await cli.run(["set", ...TWO_BATCHES], { fetch: failingAfter(1) });
  expect(r.error?.hint).toBe(
    `Re-run the same command after ${RETRY_AT}. applied lists what the call had changed before it stopped; to finish, re-run with only the rest.`,
  );
});

test("a code the command declares keeps its Exit Class and carries applied", async () => {
  const quota = batched((step) => {
    if (step === 2) throw new CliError("QUOTA_SPENT", "The quota is spent.");
  });
  const r = await quota.run(["write"]);
  expect(r.exitCode).toBe(4);
  expect(r.error).toMatchObject({ code: "QUOTA_SPENT", applied: { written: ["k1"] } });
});

test("a crash after a batch fails INTERNAL with its stack and still carries applied", async () => {
  const crash = batched((step) => {
    if (step === 2) throw new TypeError("boom");
  });
  const r = await crash.run(["write"]);
  expect(r.exitCode).toBe(1);
  expect(r.error).toMatchObject({ code: "INTERNAL", applied: { written: ["k1"] } });
  expect(r.stderr).toContain("TypeError: boom");
});

test("a failure before any report has no applied", async () => {
  const early = batched(() => {
    throw new CliError("QUOTA_SPENT", "The quota is spent.");
  });
  const r = await early.run(["write"]);
  expect(r.error?.code).toBe("QUOTA_SPENT");
  expect(r.error).not.toHaveProperty("applied");
  expect(r.error?.hint).toBeUndefined();
});

test("a call that succeeds prints its data and no applied", async () => {
  const r = await cli.run(["set", ...TWO_BATCHES], { fetch: failingAfter(2) });
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual({ written: 3 });
  expect(r.stderr).toBe("");
});

test("an applied value that fails its schema is left out with a stderr line, and the failure is otherwise unchanged", async () => {
  const wrong = batched(
    (step) => {
      if (step === 2) throw new CliError("QUOTA_SPENT", "The quota is spent.");
    },
    () => ({ written: [1] }),
  );
  const r = await wrong.run(["write"]);
  expect(r.exitCode).toBe(4);
  expect(r.error).toEqual({ code: "QUOTA_SPENT", message: "The quota is spent.", retryable: true });
  const lines = r.stderr.split("\n");
  expect(lines).toHaveLength(2);
  expect(lines[0]).toBe(
    'The Applied Part "x write" reported fails its applied schema at written.0: Invalid input: expected string, received number; it was left out.',
  );
});

const unserialisable = createCli({
  name: "x",
  version: "1.0.0",
  commands: {
    unserialisable: defineCommand({
      description: "Write once.",
      input: z.object({}),
      output: SHORT,
      applied: z.custom<{ toJSON(): never }>(),
      errors: { QUOTA_SPENT: { exit: "retryable", description: "The quota is spent." } },
      effect: "write",
      plan: () => null,
      apply: (_changes, ctx) => {
        ctx.applied({
          toJSON: () => {
            throw new Error("no JSON");
          },
        });
        throw ctx.fail("QUOTA_SPENT", "The quota is spent.");
      },
    }),
  },
});

const UNSERIALISABLE_LINE =
  'The Applied Part "x unserialisable" reported cannot be serialised; it was left out.';

test("an applied value JSON cannot hold is left out with a stderr line, and the failure is otherwise unchanged", async () => {
  const r = await unserialisable.run(["unserialisable"]);
  expect(r.exitCode).toBe(4);
  expect(r.error).toEqual({ code: "QUOTA_SPENT", message: "The quota is spent.", retryable: true });
  expect(r.stderr.split("\n")[0]).toBe(UNSERIALISABLE_LINE);
});

test("on a TTY, an applied value JSON cannot hold is left out with a stderr line and no hint about it", async () => {
  const r = await unserialisable.run(["unserialisable"], { isTTY: true });
  expect(r.stderr).toBe(`${UNSERIALISABLE_LINE}\nerror [QUOTA_SPENT]: The quota is spent.`);
});

test("a failure after apply returned carries no applied, since the changes are done", async () => {
  const wrong = defineCommand({
    description: "Write once.",
    input: z.object({}),
    output: SHORT,
    applied: Applied,
    effect: "write",
    plan: () => null,
    apply: (_changes, ctx) => {
      ctx.applied({ written: ["a"] });
      return { done: Number.NaN };
    },
  });
  const r = await createCli({ name: "x", version: "1.0.0", commands: { wrong } }).run(["wrong"]);
  expect(r.error?.code).toBe("OUTPUT_INVALID");
  expect(r.error).not.toHaveProperty("applied");
  expect(r.error?.hint).not.toContain("applied");
});

test("a destructive command that crashes after a report carries applied", async () => {
  const wipe = defineCommand({
    description: "Wipe the keys of a project.",
    input: z.object({ project: z.string().describe("Project") }),
    output: SHORT,
    applied: Applied,
    positionals: ["project"],
    effect: "destructive",
    target: "project",
    plan: () => ["a", "b"],
    apply: (keys, ctx) => {
      ctx.applied({ written: keys.slice(0, 1) });
      throw new TypeError("boom");
    },
  });
  const r = await createCli({ name: "x", version: "1.0.0", commands: { wipe } }).run([
    "wipe",
    "p",
    "--confirm",
    "p",
  ]);
  expect(r.error).toMatchObject({ code: "INTERNAL", applied: { written: ["a"] } });
});

test("a person on a TTY reads applied under the error", async () => {
  const r = await cli.run(["set", ...TWO_BATCHES], { fetch: failingAfter(1), isTTY: true });
  expect(r.stderr).toContain('\n  applied: {"written":["a","b"]}');
});

test("a write that returns ctx.again carries no applied", async () => {
  const login = defineCommand({
    description: "Sign in.",
    input: z.object({}),
    output: SHORT,
    applied: Applied,
    effect: "write",
    plan: () => null,
    apply: (_changes, ctx) => {
      ctx.applied({ written: ["a"] });
      return ctx.again({ done: 1 });
    },
  });
  const r = await createCli({ name: "x", version: "1.0.0", commands: { login } }).run(["login"]);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toBe('{"next":{"command":"x login"}}');
});

function hangsAfterReport(
  reported: unknown,
  onRunEnd?: Parameters<typeof createCli>[0]["onRunEnd"],
) {
  let reached: () => void = () => undefined;
  const reporting = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const hang = defineCommand({
    description: "Write, then hang.",
    input: z.object({}),
    output: SHORT,
    applied: Applied,
    effect: "write",
    plan: () => null,
    apply: (_changes, ctx) => {
      // @ts-expect-error `reported` is not typed by the schema
      ctx.applied(reported);
      reached();
      return new Promise<never>(() => undefined);
    },
  });
  const hanging = createCli({
    name: "x",
    version: "1.0.0",
    commands: { hang },
    ...(onRunEnd ? { onRunEnd } : {}),
  });
  return { hanging, reporting };
}

async function cancelledPastGrace(hanging: ReturnType<typeof createCli>, reporting: Promise<void>) {
  vi.useFakeTimers();
  const cancel = new AbortController();
  const call = hanging.run(["hang"], { signal: cancel.signal });
  await reporting;
  cancel.abort("SIGINT");
  await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS);
  return call;
}

test("a call whose last report fails its schema and runs past the Cancel Grace exits 130 with no Framework Line", async () => {
  const { hanging, reporting } = hangsAfterReport({ written: [1] });
  const r = await cancelledPastGrace(hanging, reporting);
  expect([r.exitCode, r.stdout, r.stderr]).toEqual([130, "", ""]);
});

test("a call that reported applied and is cancelled past the grace leaves onRunEnd only the Cancel Grace, as one that started a job", async () => {
  let called = false;
  const { hanging, reporting } = hangsAfterReport({ written: ["a"] }, () => {
    called = true;
  });
  const r = await cancelledPastGrace(hanging, reporting);
  expect([r.exitCode, called]).toEqual([130, false]);
  expect(r.stderr).toContain("onRunEnd was not called: the shutdown grace had run out.");
});

test("a call that reported applied and runs past the Cancel Grace ends 130 with a CANCELLED Error Line carrying it", async () => {
  const { hanging, reporting } = hangsAfterReport({ written: ["a"] });
  const r = await cancelledPastGrace(hanging, reporting);
  expect([r.exitCode, r.stdout]).toEqual([130, ""]);
  expect(r.error).toEqual({
    code: "CANCELLED",
    message: '"x hang" was cancelled by SIGINT after it changed part of what it was asked to.',
    hint: "applied lists what the call had changed before it stopped; to finish, re-run with only the rest.",
    applied: { written: ["a"] },
    retryable: false,
  });
});

test("--schema publishes the applied schema beside output", async () => {
  const r = await cli.run(["set", "--schema"]);
  const described = z.object({ applied: z.unknown() }).parse(r.data);
  expect(described.applied).toEqual({
    type: "object",
    properties: { written: { type: "array", items: { type: "string" } } },
    required: ["written"],
    additionalProperties: false,
  });
});

test("--schema of a command without applied has none", async () => {
  const plain = defineCommand({
    description: "Write once.",
    input: z.object({}),
    output: SHORT,
    effect: "write",
    plan: () => null,
    apply: () => ({ done: 1 }),
  });
  const r = await createCli({ name: "x", version: "1.0.0", commands: { plain } }).run([
    "plain",
    "--schema",
  ]);
  expect(r.data).not.toHaveProperty("applied");
});

test("help says a failure part-way carries applied", async () => {
  const r = await cli.run(["set", "--help"]);
  expect(r.stdout).toContain(
    "Applied Part: a failure part-way carries applied, what it had changed; --schema shows its shape.",
  );
});

test("only apply of a change that declares applied has ctx.applied, typed by the schema, as the @ts-expect-error lines assert", () => {
  const plain = defineCommand({
    description: "Write once.",
    input: z.object({}),
    output: SHORT,
    effect: "write",
    plan: () => null,
    apply: (_changes, ctx) => {
      // @ts-expect-error a change that declares no applied has no ctx.applied
      ctx.applied;
      return { done: 1 };
    },
  });
  const typed = defineCommand({
    description: "Write once.",
    input: z.object({}),
    output: SHORT,
    applied: Applied,
    effect: "write",
    plan: (_input, ctx) => {
      // @ts-expect-error plan's Context has no applied
      ctx.applied;
      return null;
    },
    apply: (_changes, ctx) => {
      expectTypeOf(ctx.applied).parameter(0).toEqualTypeOf<{ written: string[] }>();
      // @ts-expect-error the value fails the applied schema
      ctx.applied({ written: [1] });
      return { done: 1 };
    },
  });
  expectTypeOf(plain.applied).toEqualTypeOf<undefined>();
  expectTypeOf(typed.applied).toEqualTypeOf<typeof Applied | undefined>();
});

test("createCli reports applied on a read command or a write job, which the types already refuse", () => {
  const status = defineCommand({
    description: "Show.",
    input: z.object({ id: z.string().describe("Id") }),
    output: z.string(),
    job: { done: () => true },
    run: () => "done",
  });
  const commands = {
    status,
    read: defineCommand({
      description: "Read.",
      input: z.object({}),
      // @ts-expect-error a read command declares no applied
      applied: Applied,
      run: () => null,
    }),
    job: defineCommand({
      description: "Start.",
      input: z.object({}),
      effect: "write",
      job: { resume: status },
      // @ts-expect-error a write job declares no applied
      applied: Applied,
      plan: () => null,
      apply: (_changes, ctx) => ctx.resume({ id: "d7" }),
    }),
  };
  expect(() => createCli({ name: "x", version: "1.0.0", commands })).toThrow(
    [
      "Invalid command definitions:",
      "  read: applied is for a write or destructive command that is not a job.",
      "  job: applied is for a write or destructive command that is not a job.",
    ].join("\n"),
  );
});
