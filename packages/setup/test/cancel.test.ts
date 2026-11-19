import { execFileSync, spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import { z } from "zod";
import { SCOPED, scratch, writePackage } from "./machine.ts";
import { type Registry, startRegistry } from "./registry.ts";

const ErrorLine = z.object({
  error: z.object({ code: z.string(), hint: z.string(), details: z.unknown() }),
});

const ABORT_GRACE_MS = 2000;
const TEST_TIMEOUT_MS = 30_000;
const PGREP_NO_MATCH = 1;

const fixture = fileURLToPath(new URL("./fixtures/setup-cli.ts", import.meta.url));

let registry: Registry | undefined;

afterEach(async () => {
  await registry?.close();
  registry = undefined;
});

const childrenOf = (pid: number): number[] => {
  try {
    return execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" })
      .trim()
      .split("\n")
      .map(Number);
  } catch (error) {
    if (error instanceof Error && "status" in error && error.status === PGREP_NO_MATCH) return [];
    throw error;
  }
};

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
};

test.skipIf(process.platform === "win32")(
  "SIGTERM during an npm step stops npm and ends the call within the grace as NPM_FAILED",
  async () => {
    registry = await startRegistry({ name: SCOPED.name, latest: "1.1.0", hang: true });
    const root = await scratch();
    const packageDir = join(root, "running");
    await writePackage(packageDir, { name: SCOPED.name, version: "1.0.0", registry: registry.url });
    const child = spawn(process.execPath, ["--conditions=source", fixture, "setup"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        FIXTURE_PACKAGE_DIR: packageDir,
        npm_config_cache: join(root, "npm-cache"),
      },
    });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
    const pid = child.pid;
    if (pid === undefined) throw new Error("The fixture did not start.");

    await registry.requested;
    const npmChildren = childrenOf(pid);
    expect(npmChildren.length).toBeGreaterThan(0);
    const sent = Date.now();
    child.kill("SIGTERM");
    const exitCode = await exited;

    expect(Date.now() - sent).toBeLessThan(ABORT_GRACE_MS);
    expect(exitCode).toBe(1);
    const { error } = ErrorLine.parse(JSON.parse(stderr.trimEnd().split("\n").at(-1) ?? ""));
    expect(error).toMatchObject({ code: "NPM_FAILED", details: { signal: "SIGTERM" } });
    expect(error.hint).toContain("tool setup");
    expect(npmChildren.filter(isRunning)).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);
