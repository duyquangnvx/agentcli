import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync } from "node:fs";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

import { testWithDevNull, testWithSignals } from "./platform.ts";

const fixture = fileURLToPath(new URL("./fixtures/process-cli.ts", import.meta.url));
const READY_FD = 3;
const UNOPENED_FD = "1000";

function run(argv: readonly string[], readyFd: string) {
  const child = spawn(process.execPath, [fixture, ...argv], {
    stdio: ["ignore", "pipe", "pipe", "pipe"],
    env: { ...process.env, AGENTCLI_READY_FD: readyFd },
  });
  const [, stdout, stderr, ready] = child.stdio;
  if (!(stdout instanceof Readable && stderr instanceof Readable && ready instanceof Readable)) {
    throw new Error("Expected readable pipes at fds 1, 2 and 3.");
  }
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve, reject) => {
      child.on("error", reject);
      child.on("exit", (code, signal) => resolve({ code, signal }));
    },
  );
  return { child, ready: text(ready), stdout: text(stdout), stderr: text(stderr), exited };
}

testWithSignals(
  "main writes one newline to AGENTCLI_READY_FD once its SIGTERM handler is installed, then closes it and unsets the variable",
  async () => {
    const call = run(["ready-env"], String(READY_FD));
    expect(await call.ready).toBe("\n");
    call.child.kill("SIGTERM");
    expect(await call.exited).toEqual({ code: 143, signal: null });
    expect(await call.stderr).toMatch(/^AGENTCLI_READY_FD is unset\n/);
  },
);

test.each(["x", "-1", "3.5", "", " 3", "0", "1", "2", "2147483648"])(
  "AGENTCLI_READY_FD=%j fails ENV_INVALID",
  async (value) => {
    const call = run(["echo", "--text", "hi"], value);
    expect(await call.exited).toEqual({ code: 2, signal: null });
    expect(await call.stdout).toBe("");
    expect(await call.stderr).toMatch(
      /^\{"error":\{"code":"ENV_INVALID","message":"AGENTCLI_READY_FD is .*, not a file descriptor from 3 to 2147483647/,
    );
  },
);

test("an AGENTCLI_READY_FD that can be neither written nor closed fails ENV_INVALID, naming both failures", async () => {
  const call = run(["echo", "--text", "hi"], UNOPENED_FD);
  expect(await call.exited).toEqual({ code: 2, signal: null });
  expect(await call.stdout).toBe("");
  expect(await call.stderr).toMatch(
    /^\{"error":\{"code":"ENV_INVALID","message":"AGENTCLI_READY_FD names file descriptor 1000, which could not be written: [^"]*write; then [^"]*close"/,
  );
});

const hookFixture = fileURLToPath(new URL("./fixtures/ready-hook-cli.ts", import.meta.url));

testWithDevNull(
  "an AGENTCLI_READY_FD that cannot be written is closed before onRunEnd runs",
  async () => {
    const devNull = openSync("/dev/null", "r");
    try {
      const child = spawn(process.execPath, [hookFixture, "echo", "--text", "hi"], {
        stdio: ["ignore", "pipe", "pipe", devNull],
        env: { ...process.env, AGENTCLI_READY_FD: String(READY_FD) },
      });
      const [, , pipe] = child.stdio;
      if (!(pipe instanceof Readable)) throw new Error("Expected a readable pipe at fd 2.");
      const stderr = text(pipe);
      const [code]: readonly unknown[] = await once(child, "exit");
      expect(code).toBe(2);
      const lines = (await stderr).trimEnd().split("\n");
      expect(lines[0]).toBe(`fd ${READY_FD} is closed`);
      expect(lines.at(-1)).toMatch(/^\{"error":\{"code":"ENV_INVALID"/);
    } finally {
      closeSync(devNull);
    }
  },
);
