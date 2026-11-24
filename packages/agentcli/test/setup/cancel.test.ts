import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, expect, test } from "vitest";
import { z } from "zod";

import { SCOPED, scratch, writePackage } from "./machine.ts";
import { type Registry, type RegistryOptions, startRegistry, tarballOf } from "./registry.ts";

const ErrorLine = z.object({
  error: z.object({ code: z.string(), hint: z.string(), details: z.unknown() }),
});

const TEST_TIMEOUT_MS = 60_000;
const PGREP_NO_MATCH = 1;
const POLL_MS = 50;

const fixture = fileURLToPath(new URL("./fixtures/setup-cli.ts", import.meta.url));

// The test finds npm and its scripts as the fixture's descendants with pgrep, which some minimal images lack.
const hasPgrep = spawnSync("pgrep", ["-P", String(process.pid)]).error === undefined;
const SIGNALS_REACH_NPM = process.platform !== "win32" && hasPgrep;
// oxlint-disable-next-line vitest/no-disabled-tests, vitest/valid-title -- the Contract's signal handling is POSIX-only, as docs/reference/contract.md#cancelling-a-call states; valid-title reads runIf's condition as a title.
const testWithSignalsAndPgrep = test.runIf(SIGNALS_REACH_NPM);

let registry: Registry | undefined;
let spawned: ChildProcess | undefined;
let descendants: readonly number[] = [];

const ZOMBIE_STATE = "Z";

// A zombie answers signal 0 until its parent reaps it, which a container's PID 1 may never do.
const isZombie = (pid: number): boolean =>
  spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" })
    .stdout.trim()
    .startsWith(ZOMBIE_STATE);

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
  return !isZombie(pid);
};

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

const descendantsOf = (pid: number): number[] =>
  childrenOf(pid).flatMap((child) => [child, ...descendantsOf(child)]);

afterEach(async () => {
  const pid = spawned?.pid;
  const left = [...descendants, ...(pid === undefined ? [] : descendantsOf(pid))];
  for (const each of left.filter(isRunning)) process.kill(each, "SIGKILL");
  spawned?.kill("SIGKILL");
  spawned = undefined;
  descendants = [];
  await registry?.close();
  registry = undefined;
});

const until = async (ready: () => boolean, exited: Promise<unknown>): Promise<boolean> => {
  let done = false;
  void exited.then(() => {
    done = true;
  });
  // oxlint-disable-next-line eslint/no-unmodified-loop-condition -- the exited callback sets done between polls.
  while (!done) {
    if (ready()) return true;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return false;
};

interface Blocked {
  readonly registry: Omit<RegistryOptions, "name" | "latest">;
  readonly env: Readonly<Record<string, string>>;
  /** True once npm is blocked where the test means to cancel it. */
  readonly ready: (root: string) => boolean;
}

const blockedAt = async (step: "packument" | "tarball" | "postinstall"): Promise<Blocked> => {
  if (step !== "postinstall") {
    let holding = false;
    return {
      registry: { hang: step },
      env: {},
      ready: () => {
        void registry?.holding.then(() => {
          holding = true;
        });
        return holding;
      },
    };
  }
  const script = `node -e "require('fs').writeFileSync('started', ''); setInterval(() => {}, 1000)"`;
  return {
    registry: {
      tarball: await tarballOf(SCOPED.name, "1.1.0", { postinstall: script }),
      scripts: { postinstall: script },
    },
    // npm 12 runs a dependency's install scripts only for the packages this lists.
    env: { npm_config_allow_scripts: SCOPED.name },
    ready: (root) =>
      existsSync(join(root, "prefix", "lib", "node_modules", SCOPED.name, "started")),
  };
};

testWithSignalsAndPgrep.each(["packument", "tarball", "postinstall"] as const)(
  "SIGTERM while npm waits on the %s stops npm and all it started, and fails as NPM_FAILED",
  async (step) => {
    const blocked = await blockedAt(step);
    registry = await startRegistry({ name: SCOPED.name, latest: "1.1.0", ...blocked.registry });
    const root = await scratch();
    const packageDir = join(root, "running");
    await writePackage(packageDir, { name: SCOPED.name, version: "1.0.0", registry: registry.url });
    const child = spawn(process.execPath, ["--conditions=source", fixture, "setup"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        FIXTURE_PACKAGE_DIR: packageDir,
        HOME: join(root, "home"),
        XDG_CONFIG_HOME: join(root, "home", ".config"),
        npm_config_cache: join(root, "npm-cache"),
        npm_config_prefix: join(root, "prefix"),
        ...blocked.env,
      },
    });
    spawned = child;
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
    const pid = child.pid;
    if (pid === undefined) throw new Error("The fixture did not start.");

    if (!(await until(() => blocked.ready(root), exited))) {
      throw new Error(`The fixture exited before npm was blocked: ${stderr}`);
    }
    descendants = descendantsOf(pid);
    expect(descendants.length).toBeGreaterThan(0);
    child.kill("SIGTERM");
    const exitCode = await exited;

    expect(exitCode).toBe(1);
    const { error } = ErrorLine.parse(JSON.parse(stderr.trimEnd().split("\n").at(-1) ?? ""));
    expect(error).toMatchObject({ code: "NPM_FAILED", details: { signal: "SIGTERM" } });
    expect(error.hint).toContain("tool setup");
    expect(descendants.filter(isRunning)).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);
