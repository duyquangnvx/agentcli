import { expect, test } from "vitest";
import { z } from "zod";
import { createCli, defineCommand } from "../src/index.ts";

const fetchTodo = defineCommand({
  description: "Fetch a todo.",
  input: z.object({}),
  errors: {
    NOT_FOUND: { exit: "notFound", description: "No todo has that id." },
    RATE_LIMITED: { exit: "retryable", description: "The server asked us to slow down." },
  },
  examples: [{ input: {} }],
  run: () => null,
});
const plain = defineCommand({
  description: "Do nothing.",
  input: z.object({}),
  examples: [{ input: {} }],
  run: () => null,
});
const cli = createCli({ name: "x", version: "1.0.0", commands: { fetch: fetchTodo, plain } });

test("--schema publishes a command's error codes with their exit codes", async () => {
  expect((await cli.run(["fetch", "--schema"])).data.errors).toEqual({
    NOT_FOUND: { exitCode: 3, description: "No todo has that id." },
    RATE_LIMITED: { exitCode: 4, description: "The server asked us to slow down." },
  });
  expect((await cli.run(["plain", "--schema"])).data).not.toHaveProperty("errors");
});

test("command help lists each error code with its exit code and description", async () => {
  const help = (await cli.run(["fetch", "--help"])).stdout;
  expect(help).toContain(
    [
      "Errors:",
      "  NOT_FOUND     3  No todo has that id.",
      "  RATE_LIMITED  4  The server asked us to slow down.",
    ].join("\n"),
  );
  expect((await cli.run(["plain", "--help"])).stdout).not.toContain("Errors:");
});

// The @ts-expect-error lines are the assertions: typecheck fails if either stops being an error.
test("an error code's exit must be an Exit Class other than ok", () => {
  const failing = (errors: Parameters<typeof defineCommand>[0]["errors"]) =>
    defineCommand({
      description: "Fail.",
      input: z.object({}),
      errors,
      examples: [{ input: {} }],
      run: () => null,
    });
  // @ts-expect-error ok is not a failure.
  failing({ BAD: { exit: "ok", description: "Bad." } });
  // @ts-expect-error not an Exit Class.
  failing({ BAD: { exit: "missing", description: "Bad." } });
  expect(failing({ BAD: { exit: "permission", description: "Bad." } }).errors).toBeDefined();
});

test("an error code that is not UPPER_SNAKE or has no description fails createCli", () => {
  const sloppy = defineCommand({
    description: "Fail.",
    input: z.object({}),
    errors: {
      notFound: { exit: "notFound", description: "Missing." },
      GONE: { exit: "notFound", description: " " },
    },
    examples: [{ input: {} }],
    run: () => null,
  });
  expect(() => createCli({ name: "x", version: "1.0.0", commands: { sloppy } })).toThrow(
    new Error(
      [
        "Invalid command definitions:",
        '  sloppy: Error code "notFound" is not UPPER_SNAKE_CASE.',
        '  sloppy: Error code "GONE" has no description.',
      ].join("\n"),
    ),
  );
});
