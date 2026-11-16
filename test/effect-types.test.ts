import { expect, test } from "vitest";
import { z } from "zod";
import { defineCommand, type Example } from "../src/index.ts";

// The @ts-expect-error lines are the assertions: `npm run typecheck` fails if any of them stops being an error.
test("the effect decides whether a command has run or plan/apply", () => {
  const input = z.object({});
  const examples: [Example<typeof input>] = [{ input: {} }];

  // @ts-expect-error a write command must not define run
  defineCommand({
    description: "x",
    input,
    examples,
    effect: "write",
    run: () => 1,
  });
  // @ts-expect-error a write command needs plan and apply
  defineCommand({
    description: "x",
    input,
    examples,
    effect: "destructive",
    plan: () => 1,
  });
  // @ts-expect-error a read command must not define plan
  defineCommand({
    description: "x",
    input,
    examples,
    run: () => 1,
    plan: () => 1,
  });

  const write = defineCommand({
    description: "x",
    input,
    examples,
    effect: "write",
    // @ts-expect-error plan must return exactly what apply accepts
    plan: () => ({ n: 1 }),
    apply: (changes: { m: string }) => changes.m,
  });
  expect(write.effect).toBe("write");
});

test("a command needs at least one example", () => {
  const input = z.object({});

  // @ts-expect-error examples is required
  defineCommand({ description: "x", input, run: () => 1 });
  // @ts-expect-error examples must not be empty
  defineCommand({ description: "x", input, examples: [], run: () => 1 });

  expect(
    defineCommand({
      description: "x",
      input,
      examples: [{ input: {} }],
      run: () => 1,
    }).examples,
  ).toHaveLength(1);
});
