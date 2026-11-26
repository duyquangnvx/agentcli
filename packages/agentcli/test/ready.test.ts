import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

import { testWithSignals } from "./platform.ts";

const fixture = fileURLToPath(new URL("./fixtures/process-cli.ts", import.meta.url));

function run(argv: readonly string[], readySocket: string) {
  const child = spawn(process.execPath, [fixture, ...argv], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, AGENTCLI_READY_SOCKET: readySocket },
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve, reject) => {
      child.on("error", reject);
      child.on("exit", (code, signal) => resolve({ code, signal }));
    },
  );
  let logged = "";
  const waiting: { line: string; resolve: () => void }[] = [];
  child.stderr.on("data", (chunk: Buffer) => {
    logged += chunk.toString("utf8");
    for (const each of waiting) if (logged.includes(each.line)) each.resolve();
  });
  const logs = (line: string) =>
    new Promise<void>((resolve) => {
      if (logged.includes(line)) resolve();
      else waiting.push({ line, resolve });
    });
  return { child, stdout: text(child.stdout), stderr: text(child.stderr), exited, logs };
}

async function listening({ holdOpen = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "ready-"));
  const path = join(dir, "s");
  const received: string[] = [];
  const connections = new Set<Socket>();
  let delivered: (payload: string) => void = () => undefined;
  const first = new Promise<string>((resolve) => {
    delivered = resolve;
  });
  const server = createServer({ allowHalfOpen: holdOpen }, (socket: Socket) => {
    connections.add(socket);
    const index = received.push("") - 1;
    socket.on("data", (chunk: Buffer) => {
      received[index] += chunk.toString("utf8");
      delivered(received[index] ?? "");
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  return {
    path,
    received,
    first,
    close: async () => {
      for (const socket of connections) socket.destroy();
      server.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

testWithSignals(
  "main handles a SIGTERM sent the moment its newline reaches AGENTCLI_READY_SOCKET",
  async () => {
    const ready = await listening();
    try {
      const call = run(["ready-env"], ready.path);
      expect(await ready.first).toBe("\n");
      call.child.kill("SIGTERM");
      expect(await call.exited).toEqual({ code: 143, signal: null });
      expect(ready.received).toEqual(["\n"]);
    } finally {
      await ready.close();
    }
  },
);

testWithSignals("main removes AGENTCLI_READY_SOCKET before the command runs", async () => {
  const ready = await listening();
  try {
    const call = run(["ready-env"], ready.path);
    await call.logs("AGENTCLI_READY_SOCKET is unset\n");
    call.child.kill("SIGTERM");
    expect(await call.exited).toEqual({ code: 143, signal: null });
  } finally {
    await ready.close();
  }
});

const HELD_OPEN_TEST_MS = 20_000;

testWithSignals(
  "a listener that keeps the connection open after reading the newline does not hold the call",
  async () => {
    const ready = await listening({ holdOpen: true });
    try {
      const call = run(["echo", "--text", "hi"], ready.path);
      expect(await call.exited).toEqual({ code: 0, signal: null });
      expect(await call.stdout).toBe('"hi"\n');
      expect(ready.received).toEqual(["\n"]);
    } finally {
      await ready.close();
    }
  },
  HELD_OPEN_TEST_MS,
);

test.each(["", "ready.sock", "./ready.sock"])(
  "AGENTCLI_READY_SOCKET=%j, not an absolute path, fails ENV_INVALID with stdout and stderr intact",
  async (value) => {
    const call = run(["echo", "--text", "hi"], value);
    expect(await call.exited).toEqual({ code: 2, signal: null });
    expect(await call.stdout).toBe("");
    expect(await call.stderr).toMatch(
      /^\{"error":\{"code":"ENV_INVALID","message":"AGENTCLI_READY_SOCKET is .*, not an absolute path to a socket\."/,
    );
  },
);

testWithSignals(
  "an AGENTCLI_READY_SOCKET nothing listens on fails ENV_INVALID with stdout and stderr intact",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "ready-"));
    try {
      const call = run(["echo", "--text", "hi"], join(dir, "gone"));
      expect(await call.exited).toEqual({ code: 2, signal: null });
      expect(await call.stdout).toBe("");
      expect(await call.stderr).toMatch(
        /^\{"error":\{"code":"ENV_INVALID","message":"AGENTCLI_READY_SOCKET names [^"]*gone, which could not be reached: /,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
