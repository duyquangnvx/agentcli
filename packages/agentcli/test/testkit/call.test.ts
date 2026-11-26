import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect } from "vitest";

import { call, type Spawner } from "../../src/testkit/call.ts";
import { testWithTestkit } from "../platform.ts";

const DEADLINE_MS = 800;
const SIGTERM_AFTER_MS = 2_000;
const QUICK_MS = 5_000;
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

const timeouts = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;

testWithTestkit(
  "a call that exits 0 while a grandchild still holds fd 3 is reported as exited",
  async () => {
    const started = performance.now();
    const c = await withScript(
      `sleep 60 </dev/null >/dev/null 2>&1 &
echo '{}'
`,
      (spawner) => call({ ...spawner, command: [SHELL, ...spawner.command.slice(1)] }, ["show"]),
    );
    expect(c).toMatchObject({ kind: "exited", exitCode: 0 });
    expect(performance.now() - started).toBeLessThan(QUICK_MS);
  },
  QUICK_MS * 2,
);

testWithTestkit("a readiness byte written just before exit still counts as ready", async () => {
  const c = await withScript(
    `import { writeSync } from "node:fs";
writeSync(3, "\\n");
process.exit(0);`,
    (spawner) => call(spawner, ["show"]),
  );
  expect(c).toMatchObject({ kind: "exited", readyMs: expect.any(Number) });
});

testWithTestkit(
  "a readiness byte a grandchild holding stdout and fd 3 writes after the CLI exited still counts as ready",
  async () => {
    const c = await withScript(
      `( sleep 0.3; printf '\\n' >&3; sleep 0.3 ) </dev/null 2>/dev/null &
exit 0
`,
      (spawner) => call({ ...spawner, command: [SHELL, ...spawner.command.slice(1)] }, ["show"]),
    );
    expect(c).toMatchObject({ kind: "exited", exitCode: 0, readyMs: expect.any(Number) });
  },
);

testWithTestkit(
  "a readiness byte that arrives after the deadline arms no timer once the call returns",
  async () => {
    const c = await withScript(
      `import { writeSync } from "node:fs";
process.on("SIGTERM", () => {
  writeSync(3, "\\n");
  setTimeout(() => process.exit(143), 100);
});
setInterval(() => {}, 1000);`,
      (spawner) =>
        call(spawner, ["show"], { deadlineMs: DEADLINE_MS, sigtermAfterMs: SIGTERM_AFTER_MS }),
    );
    expect(c.kind).toBe("killed");
    expect(timeouts()).toBe(0);
  },
);
