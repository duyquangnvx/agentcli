import { expect, test } from "vitest";
import { z } from "zod";
import {
  CliError,
  createCli,
  defineCommand,
  ExitCode,
  UsageError,
} from "../src/index.js";

const failing = (error: unknown) =>
  createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      go: defineCommand({
        description: "Fail.",
        input: z.object({}),
        examples: [{ input: {} }],
        run: () => {
          throw error;
        },
      }),
    },
  });

test("exit classes have stable numbers", () => {
  expect(ExitCode).toEqual({
    ok: 0,
    failure: 1,
    usage: 2,
    notFound: 3,
    retryable: 4,
    permission: 5,
  });
});

test("a retryable error exits 4 and says so in the envelope", async () => {
  const r = await failing(
    new CliError("RATE_LIMITED", "Slow down.", {
      exitCode: ExitCode.retryable,
    }),
  ).run(["go"]);
  expect(r.exitCode).toBe(4);
  expect(r.envelope?.error).toEqual({
    code: "RATE_LIMITED",
    message: "Slow down.",
    retryable: true,
  });
});

test("non-retryable errors carry retryable: false", async () => {
  const denied = await failing(
    new CliError("FORBIDDEN", "No.", { exitCode: ExitCode.permission }),
  ).run(["go"]);
  expect(denied.exitCode).toBe(5);
  expect(denied.envelope?.error?.retryable).toBe(false);
  const crash = await failing(new Error("boom")).run(["go"]);
  expect(crash.exitCode).toBe(1);
  expect(crash.envelope?.error).toEqual({
    code: "INTERNAL",
    message: "boom",
    retryable: false,
  });
});

test("an unexpected error's stack goes to stderr so the author can find it", async () => {
  const thrower = failing(new Error("boom"));
  for (const isTTY of [false, true]) {
    const r = await thrower.run(["go"], { isTTY });
    expect(r.stderr).toMatch(/Error: boom\n\s+at /);
  }
  const expected = await failing(new CliError("NOPE", "No.")).run(["go"]);
  expect(expected.stderr).toBe("");
});

test("help documents every exit class", async () => {
  const help = (await failing(null).run([])).stdout;
  expect(help).toMatch(/3 not found, 4 retryable, 5 permission/);
});

test("a usage error with an empty hint gets the default usage hint", async () => {
  const r = await failing(new UsageError("BAD", "m", { hint: "" })).run(["go"]);
  expect(r.envelope?.error?.hint).toBe(
    'Usage: x go [flags]. Run "x go --help" for flags and examples.',
  );
});
