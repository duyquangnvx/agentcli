import http from "node:http";

import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { createCli, defineCommand } from "../src/index.ts";

const LATE_FETCH_MS = 10;

const original = Object.getOwnPropertyDescriptor(http, "setGlobalProxyFromEnv");

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (original) Object.defineProperty(http, "setGlobalProxyFromEnv", original);
  process.exitCode = 0;
});

test("the older-Node proxy warning of a request sent after the call ended never follows the Error Line", async () => {
  Reflect.deleteProperty(http, "setGlobalProxyFromEnv");
  vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:9");
  vi.stubEnv("NODE_USE_ENV_PROXY", "");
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
  const stderr: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown, ...rest: unknown[]) => {
    if (String(chunk)) stderr.push(String(chunk));
    const callback = rest.find((arg) => typeof arg === "function");
    if (callback) queueMicrotask(() => callback());
    return true;
  });
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process, "exit").mockImplementation((() => undefined) as typeof process.exit);
  await cli.main(["race"]);
  await new Promise((resolve) => setTimeout(resolve, LATE_FETCH_MS * 3));
  await late;
  expect(stderr.at(-1)).toMatch(/^\{"error":\{"code":"FAILED"/);
});
