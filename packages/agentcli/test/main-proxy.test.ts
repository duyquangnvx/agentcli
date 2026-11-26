import http from "node:http";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

const LATE_FETCH_MS = 10;
const WARNING = /HTTPS_PROXY is set but ignored/;

const original = Object.getOwnPropertyDescriptor(http, "setGlobalProxyFromEnv");

class Exited extends Error {}

const stderr: string[] = [];

beforeEach(() => {
  vi.resetModules();
  stderr.length = 0;
  Reflect.deleteProperty(http, "setGlobalProxyFromEnv");
  vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:9");
  vi.stubEnv("NODE_USE_ENV_PROXY", "");
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown, ...rest: unknown[]) => {
    if (String(chunk)) stderr.push(String(chunk));
    const callback = rest.find((arg) => typeof arg === "function");
    if (callback) queueMicrotask(() => callback());
    return true;
  });
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Exited();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (original) Object.defineProperty(http, "setGlobalProxyFromEnv", original);
  process.exitCode = 0;
});

test("the older-Node proxy warning of a request sent after the call ended never follows the Error Line", async () => {
  const { createCli, defineCommand } = await import("../src/index.ts");
  let late: Promise<unknown> = Promise.resolve();
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      race: defineCommand({
        description: "Fail while a request is still to be sent.",
        input: z.object({}),
        errors: { FAILED: { exit: "failure", description: "A task failed." } },
        examples: [{ input: {} }],
        run(_input, ctx) {
          late = new Promise((resolve) => {
            setTimeout(
              () => resolve(ctx.fetch("http://127.0.0.1:9/").catch(() => null)),
              LATE_FETCH_MS,
            );
          });
          throw ctx.fail("FAILED", "One task failed.");
        },
      }),
    },
  });
  await expect(cli.main(["race"])).rejects.toBeInstanceOf(Exited);
  await late;
  expect(stderr.at(-1)).toMatch(/^\{"error":\{"code":"FAILED"/);
});

test("the older-Node proxy warning of onRunEnd's first request goes to stderr through onRunEnd's log", async () => {
  const { createCli, defineCommand } = await import("../src/index.ts");
  const cli = createCli({
    name: "x",
    version: "1.0.0",
    commands: {
      get: defineCommand({
        description: "Get one without a request.",
        input: z.object({}),
        examples: [{ input: {} }],
        run: () => ({ id: 1 }),
      }),
    },
    onRunEnd: async (_run, ctx) => {
      await ctx.fetch("http://127.0.0.1:9/").catch(() => null);
    },
  });
  await expect(cli.main(["get"])).rejects.toBeInstanceOf(Exited);
  expect(stderr.filter((line) => WARNING.test(line))).toHaveLength(1);
});
