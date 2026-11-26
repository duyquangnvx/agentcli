import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect } from "vitest";

import { call, type Spawner } from "../../src/testkit/call.ts";
import { testWithTestkit } from "../platform.ts";

const SHELL = "/bin/sh";

const withScript = async <T>(source: string, use: (spawner: Spawner) => Promise<T>) => {
  const dir = await mkdtemp(join(tmpdir(), "testkit-call-"));
  try {
    const script = join(dir, "cli.mjs");
    await writeFile(script, source);
    const path = process.env.PATH;
    return await use({
      command: [process.execPath, script],
      env: path === undefined ? {} : { PATH: path },
      cwd: dir,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

testWithTestkit("a readiness byte sent just before exit still counts as ready", async () => {
  const c = await withScript(
    `import { createConnection } from "node:net";
createConnection(process.env.AGENTCLI_READY_SOCKET).end("\\n", () => process.exit(0));`,
    (spawner) => call(spawner, ["show"]),
  );
  expect(c).toMatchObject({ kind: "exited", readyMs: expect.any(Number) });
});

testWithTestkit(
  "a readiness byte a grandchild holding stdout sends after the CLI exited still counts as ready",
  async () => {
    const c = await withScript(
      `( sleep 0.3; "$NODE" -e 'require("node:net").createConnection(process.env.AGENTCLI_READY_SOCKET).end("\\n")'; sleep 0.3 ) </dev/null 2>/dev/null &
exit 0
`,
      (spawner) =>
        call(
          {
            ...spawner,
            command: [SHELL, ...spawner.command.slice(1)],
            env: { ...spawner.env, NODE: process.execPath },
          },
          ["show"],
        ),
    );
    expect(c).toMatchObject({ kind: "exited", exitCode: 0, readyMs: expect.any(Number) });
  },
);

const settlingRunner = fileURLToPath(new URL("./fixtures/settling-runner.ts", import.meta.url));
const PROMPT_EXIT_MS = 1_500;
const SETTLING_TEST_MS = 30_000;

testWithTestkit(
  "a readiness byte that arrives after the deadline keeps nothing running once the call returns",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "testkit-settling-"));
    try {
      const child = spawn(process.execPath, [settlingRunner, dir], {
        stdio: ["ignore", "pipe", "inherit"],
      });
      let output = "";
      let returnedAt: number | undefined;
      child.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString("utf8");
        returnedAt ??= performance.now();
      });
      const [code]: readonly unknown[] = await once(child, "exit");
      const exitedAt = performance.now();
      expect([code, output]).toEqual([0, "killed\n"]);
      expect(exitedAt - (returnedAt ?? exitedAt)).toBeLessThan(PROMPT_EXIT_MS);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  SETTLING_TEST_MS,
);
