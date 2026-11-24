import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import {
  type Clock,
  createCli,
  DEFAULT_WAIT_S,
  defineCommand,
  defineResource,
} from "../src/index.ts";

const fixedClock = (at: number): Clock => ({ now: () => at, sleep: async () => undefined });

test("ctx.clock in run, plan, apply and a resource's create is the clock cli.run was given", async () => {
  const seen: Record<string, Clock> = {};
  const stamp = defineResource({
    create: (ctx) => {
      seen.create = ctx.clock;
      return null;
    },
  });
  const show = defineCommand({
    description: "Show.",
    input: z.object({}),
    uses: { stamp },
    run: (_input, ctx) => {
      seen.run = ctx.clock;
      return null;
    },
  });
  const add = defineCommand({
    description: "Add.",
    input: z.object({}),
    output: z.null(),
    effect: "write",
    plan: (_input, ctx) => {
      seen.plan = ctx.clock;
      return null;
    },
    apply: (_changes, ctx) => {
      seen.apply = ctx.clock;
      return null;
    },
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { show, add } });
  const clock = fixedClock(1_700_000_000_000);
  expect((await cli.run(["show"], { clock })).exitCode).toBe(0);
  expect((await cli.run(["add"], { clock })).exitCode).toBe(0);
  expect(Object.keys(seen).toSorted()).toEqual(["apply", "create", "plan", "run"]);
  for (const each of Object.values(seen)) expect(each).toBe(clock);
});

test("without a clock, ctx.clock.now() is milliseconds since the Unix epoch", async () => {
  let now = 0;
  const show = defineCommand({
    description: "Show.",
    input: z.object({}),
    run: (_input, ctx) => {
      now = ctx.clock.now();
      return null;
    },
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { show } });
  const before = Date.now();
  await cli.run(["show"]);
  expect(now).toBeGreaterThanOrEqual(before);
  expect(now).toBeLessThanOrEqual(Date.now());
});

test("a Job Command's wait still sleeps and checks again on the system clock", async () => {
  let checks = 0;
  const status = defineCommand({
    description: "Show.",
    input: z.object({}),
    output: z.enum(["running", "done"]),
    job: { done: (state) => state === "done" },
    run: () => {
      checks += 1;
      return checks === 1 ? "running" : "done";
    },
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { status } });
  const r = await cli.run(["status", "--wait", "5"]);
  expect(r.data).toBe("done");
  expect(r.next).toBeUndefined();
  expect(checks).toBe(2);
});

test("createCli rejects a uses key named clock", () => {
  const stamp = defineResource({ create: () => null });
  const show = defineCommand({
    description: "Show.",
    input: z.object({}),
    // @ts-expect-error clock is the Context's own field
    uses: { clock: stamp },
    run: () => null,
  });
  expect(() => createCli({ name: "x", version: "1.0.0", commands: { show } })).toThrow(
    'show: uses key "clock" is a field the Context already has; rename it.',
  );
});

test("the kernel exports the default wait of a Job Command, in seconds", () => {
  expect(DEFAULT_WAIT_S).toBe(600);
});

afterEach(() => {
  vi.restoreAllMocks();
});

test("on the system clock, a wall clock set back during a check does not stretch the wait", async () => {
  let checks = 0;
  const status = defineCommand({
    description: "Show.",
    input: z.object({}),
    output: z.literal("running"),
    job: { done: () => false },
    run: () => {
      checks += 1;
      const set = Date.now() - 30_000;
      vi.spyOn(Date, "now").mockReturnValue(set);
      return "running" as const;
    },
  });
  const cli = createCli({ name: "x", version: "1.0.0", commands: { status } });
  const r = await cli.run(["status", "--wait", "0"]);
  expect(checks).toBe(1);
  expect(r.data).toBe("running");
  expect(r.next).toEqual({ command: "x status" });
});
