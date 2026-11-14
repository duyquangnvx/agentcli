import { expect, test } from "vitest";
import { z } from "zod";
import { defineCommand } from "../src/index.js";

// The @ts-expect-error lines are the assertions: `npm run typecheck` fails if any of them stops being an error.
test("the effect decides whether a command has run or plan/apply", () => {
  const input = z.object({});

  // @ts-expect-error a write command must not define run
  defineCommand({ description: "x", input, effect: "write", run: () => 1 });
  // @ts-expect-error a write command needs plan and apply
  defineCommand({ description: "x", input, effect: "destructive", plan: () => 1 });
  // @ts-expect-error a read command must not define plan
  defineCommand({ description: "x", input, run: () => 1, plan: () => 1 });

  const write = defineCommand({
    description: "x",
    input,
    effect: "write",
    // @ts-expect-error plan must return exactly what apply accepts
    plan: () => ({ n: 1 }),
    apply: (changes: { m: string }) => changes.m,
  });
  expect(write.effect).toBe("write");
});
