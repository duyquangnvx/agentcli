import { expect, test } from "vitest";

import { withCleanup } from "../../src/testkit/cleanup.ts";

const failing = (message: string) => async (): Promise<never> => {
  throw new Error(message);
};

test("the work's value comes back once the cleanup ran", async () => {
  const ran: string[] = [];
  const value = await withCleanup(
    async () => "done",
    async () => {
      ran.push("cleanup");
    },
  );
  expect([value, ran]).toEqual(["done", ["cleanup"]]);
});

test("a failing work's error comes back once the cleanup ran", async () => {
  await expect(withCleanup(failing("work"), async () => undefined)).rejects.toThrow("work");
});

test("a failing cleanup's error comes back when the work succeeded", async () => {
  await expect(withCleanup(async () => "done", failing("cleanup"))).rejects.toThrow("cleanup");
});

test("when both fail, both errors come back, the work's first", async () => {
  const error: unknown = await withCleanup(failing("work"), failing("cleanup")).catch(
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(AggregateError);
  expect(error instanceof AggregateError && error.errors).toEqual([
    new Error("work"),
    new Error("cleanup"),
  ]);
});
