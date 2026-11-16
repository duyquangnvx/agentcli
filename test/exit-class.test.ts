import { expect, test } from "vitest";
import { z } from "zod";
import { CliError, createCli, defineCommand, ExitCode, UsageError } from "../src/index.ts";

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

test("a retryable error exits 4 and says so in the Error Line", async () => {
  const r = await failing(
    new CliError("RATE_LIMITED", "Slow down.", {
      exitCode: ExitCode.retryable,
    }),
  ).run(["go"]);
  expect(r.exitCode).toBe(4);
  expect(r.error).toEqual({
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
  expect(denied.error?.retryable).toBe(false);
  const crash = await failing(new Error("boom")).run(["go"]);
  expect(crash.exitCode).toBe(1);
  expect(crash.error).toEqual({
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
  const piped = await thrower.run(["go"]);
  expect(piped.stderr).toMatch(/Error: boom\n\s+at [\s\S]*\n\{"error":\{"code":"INTERNAL"/);
  const expected = await failing(new CliError("NOPE", "No.")).run(["go"]);
  expect(expected.stderr.split("\n")).toHaveLength(1);
});

test("help documents every exit class", async () => {
  const help = (await failing(null).run([])).stdout;
  expect(help).toMatch(/3 not found, 4 retryable, 5 permission/);
  expect(help).toMatch(/A failure prints nothing on stdout; the last line of stderr is {"error"/);
});

test("root help says stdout holds only the data, and where next and dryRun go", async () => {
  const help = (await failing(null).run([])).stdout;
  expect(help).toMatch(
    /a success prints its data as one JSON value on stdout, null when there is none/,
  );
  expect(help).toMatch(
    /{"next":{"cursor","command"}}, with the command that fetches the next page, as the last line of stderr/,
  );
  expect(help).toMatch(/writes {"dryRun":true} as the last line of stderr/);
  expect(help).toMatch(/--json\s+Print JSON: data on stdout/);
  expect(help).not.toMatch(/"ok"/);
});

test("a usage error with an empty hint gets the default usage hint", async () => {
  const r = await failing(new UsageError("BAD", "m", { hint: "" })).run(["go"]);
  expect(r.error?.hint).toBe('Usage: x go [flags]. Run "x go --help" for flags and examples.');
});

const lastLine = (text: string) => JSON.parse(text.split("\n").at(-1) ?? "");

test("a failure leaves stdout empty and ends stderr with the Error Line", async () => {
  const usage = await failing(null).run(["go", "--nope"]);
  const thrown = await failing(
    new CliError("NOT_FOUND", "Gone.", { exitCode: ExitCode.notFound }),
  ).run(["go"]);
  const crash = await failing(new Error("boom")).run(["go"]);

  expect(usage.exitCode).toBe(2);
  expect(thrown.exitCode).toBe(3);
  expect(crash.exitCode).toBe(1);
  for (const r of [usage, thrown, crash]) {
    expect(r.stdout).toBe("");
    expect(lastLine(r.stderr)).toEqual({ error: r.error });
  }
  expect(usage.error?.code).toBe("UNKNOWN_FLAG");
  expect(thrown.error).toEqual({ code: "NOT_FOUND", message: "Gone.", retryable: false });
  expect(crash.error).toEqual({ code: "INTERNAL", message: "boom", retryable: false });
});

test("a command that logs and then fails: the log line comes before the Error Line", async () => {
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      go: defineCommand({
        description: "Log, then fail.",
        input: z.object({}),
        examples: [{ input: {} }],
        run: (_input, ctx) => {
          ctx.log("working");
          throw new CliError("NOPE", "No.");
        },
      }),
    },
  });
  const r = await cli.run(["go"]);
  expect(r.stderr).toBe('working\n{"error":{"code":"NOPE","message":"No.","retryable":false}}');
});
