import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { createCli, defineCommand } from "../src/index.ts";

const LATE_LOG_MS = 10;

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
});

const captured = () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr.push(String(chunk));
    return true;
  });
  return { stdout, stderr };
};

test("main writes the data to process stdout and exits 0", async () => {
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      get: defineCommand({
        description: "Get one.",
        input: z.object({}),
        examples: [{ input: {} }],
        run: () => ({ id: 1 }),
      }),
    },
  });
  const { stdout, stderr } = captured();
  await cli.main(["get"]);
  expect(process.exitCode).toBe(0);
  expect(stdout).toEqual(['{"id":1}\n']);
  expect(stderr).toEqual([]);
});

test("main writes a failure to process stderr and sets its exit code", async () => {
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      get: defineCommand({
        description: "Get one.",
        input: z.object({}),
        errors: { GONE: { exit: "notFound", description: "It is gone." } },
        examples: [{ input: {} }],
        run: (_input, ctx) => {
          throw ctx.fail("GONE", "Gone.");
        },
      }),
    },
  });
  const { stdout, stderr } = captured();
  await cli.main(["get"]);
  expect(process.exitCode).toBe(3);
  expect(stdout).toEqual([]);
  expect(stderr.join("")).toMatch(/"code":"GONE"/);
});

test("a log written after the call ended never follows the Error Line", async () => {
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      race: defineCommand({
        description: "Fail while another task still runs.",
        input: z.object({}),
        errors: { FAILED: { exit: "failure", description: "A task failed." } },
        examples: [{ input: {} }],
        async run(_input, ctx) {
          await Promise.all([
            new Promise<void>((resolve) =>
              setTimeout(() => {
                ctx.log("request finished");
                resolve();
              }, LATE_LOG_MS),
            ),
            Promise.reject(ctx.fail("FAILED", "One task failed.")),
          ]);
        },
      }),
    },
  });
  const { stderr } = captured();
  await cli.main(["race"]);
  await new Promise((resolve) => setTimeout(resolve, LATE_LOG_MS * 3));
  expect(stderr.at(-1)).toMatch(/^\{"error":\{"code":"FAILED"/);
});

test("main writes the next line, after the logs, before the data", async () => {
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      items: defineCommand({
        description: "List items.",
        input: z.object({}),
        output: z.array(z.number()),
        list: { limit: 1 },
        examples: [{ input: {} }],
        run: (_input, ctx) => {
          ctx.log("fetching");
          return ctx.page([1], "c2");
        },
      }),
    },
  });
  const written: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    written.push(`stdout ${String(chunk)}`);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    written.push(`stderr ${String(chunk)}`);
    return true;
  });
  await cli.main(["items"]);
  expect(written).toEqual([
    "stderr fetching\n",
    'stderr {"next":{"command":"x items --cursor c2","cursor":"c2"}}\n',
    "stdout [1]\n",
  ]);
});
