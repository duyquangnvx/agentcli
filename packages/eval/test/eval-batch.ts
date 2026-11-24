import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Clock } from "@duyquangnvx/agentcli";

import { cli } from "../src/cli.ts";
import { type Behaviour, type FakeClaude, fakeClaude } from "./fake-claude.ts";

export const TOKEN = "sk-ant-oat-secret-token";
export const TEST_TIMEOUT_MS = 180_000;
const POLL_MS = 20;
const EVENTUALLY_MS = 30_000;
export const FIXTURE = new URL("../fixtures/task-2.json", import.meta.url);
export const PROMPT = 'Mark "File taxes" done. Use the `todo` CLI.';

export interface Batch {
  readonly fake: FakeClaude;
  readonly result: Awaited<ReturnType<typeof cli.run>>;
  readonly report: string;
  readonly results: string;
}

export interface BatchOptions {
  readonly holdMs?: number;
  readonly versionHoldMs?: number;
  readonly barrier?: number;
  readonly clock?: (fake: FakeClaude) => Clock;
  readonly path?: (fake: FakeClaude) => string;
  readonly signal?: (fake: FakeClaude) => AbortSignal;
  readonly env?: Readonly<Record<string, string>>;
}

export const batch = (
  behaviours: readonly Behaviour[],
  argv: readonly string[],
  options: BatchOptions = {},
): Promise<Batch> => evalCall("run", behaviours, argv, options);

/** Calls the eval's `command` in-process with a fake `claude` first on PATH, reading the report it names. */
export async function evalCall(
  command: "run" | "probe",
  behaviours: readonly Behaviour[],
  argv: readonly string[],
  options: BatchOptions = {},
): Promise<Batch> {
  const fake = await fakeClaude({
    behaviours,
    holdMs: options.holdMs,
    versionHoldMs: options.versionHoldMs,
    barrier: options.barrier,
  });
  const results = await mkdtemp(join(tmpdir(), "eval-results-"));
  const env = {
    CLAUDE_CODE_OAUTH_TOKEN: TOKEN,
    EVAL_RESULTS_DIR: results,
    PATH: options.path?.(fake) ?? fake.bin,
    ...options.env,
  };
  const clock = options.clock?.(fake);
  const signal = options.signal?.(fake);
  const result = await cli.run([command, ...argv], {
    env,
    ...(clock ? { clock } : {}),
    ...(signal ? { signal } : {}),
  });
  const path = (result.data as { report?: string } | undefined)?.report;
  const report = path ? await readFile(path, "utf8") : "";
  return { fake, result, report, results };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function eventually(
  check: () => Promise<boolean> | boolean,
  what: string,
): Promise<void> {
  const deadline = Date.now() + EVENTUALLY_MS;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Still not true after ${EVENTUALLY_MS} ms: ${what}`);
    await sleep(POLL_MS);
  }
}

export const whenHanging = (fake: FakeClaude, count: number, signal?: AbortSignal) =>
  eventually(
    async () => signal?.aborted === true || (await fake.hanging()).length >= count,
    "runs hanging",
  );

export const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
};
