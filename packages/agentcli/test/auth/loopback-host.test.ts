import { fileURLToPath } from "node:url";

import { afterEach, expect, test, vi } from "vitest";

import { hostOf } from "../../src/internal/loopback-host.ts";

const entry = fileURLToPath(new URL("./report-call-bin.ts", import.meta.url));

afterEach(() => {
  vi.unstubAllEnvs();
});

test("launch runs the entry again with the call's words and environment, not the host process's", async () => {
  vi.stubEnv("ACME_HOST_ONLY", "from the host");
  const host = hostOf({
    argv: ["auth", "login"],
    env: { ACME_GIVEN: "from the call" },
    isTTY: false,
    relaunch: { command: process.execPath, args: [entry] },
    fallbackHome: undefined,
    updateCache: undefined,
  });

  const listening = await host.launch("flow-1");

  if (listening.kind !== "listening") throw new Error(`The listener failed: ${listening.message}`);
  const reported = new URL(listening.authorizationUrl).searchParams;
  expect(JSON.parse(reported.get("argv") ?? "")).toEqual(["auth", "login"]);
  expect(reported.get("flow")).toBe("flow-1");
  expect(reported.get("given")).toBe("from the call");
  expect(reported.get("hostOnly")).toBe("");
});

test("launch fails, naming main(), when the call has no entry to run again", async () => {
  const host = hostOf({
    argv: ["auth", "login"],
    env: {},
    isTTY: false,
    relaunch: undefined,
    fallbackHome: undefined,
    updateCache: undefined,
  });
  await expect(host.launch("flow-1")).rejects.toThrow(/main\(\)/);
});
