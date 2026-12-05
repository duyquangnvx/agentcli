import {
  type ChildProcessByStdio,
  type SpawnOptionsWithStdioTuple,
  type StdioPipe,
  spawn,
} from "node:child_process";
import { userInfo } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

import { testWithSignals } from "./platform.ts";

const ABORT_GRACE_MS = 2000;

const fixture = fileURLToPath(new URL("./fixtures/process-cli.ts", import.meta.url));

interface Ended {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface Spawned {
  readonly child: ChildProcessByStdio<Writable, Readable, Readable>;
  readonly ended: Promise<Ended>;
  /** Settles once stderr has printed `text`. */
  logged(text: string): Promise<void>;
}

/** `node fixture ...argv`, optionally under `sh -c '... 2>&1'`, with one stream's read end closed before it writes. */
interface RunOptions {
  readonly merged?: boolean;
  readonly closed?: "stdout" | "stderr";
  /** Leave stdin an open pipe that never ends, instead of empty. */
  readonly openStdin?: boolean;
  /** Stop reading this stream after its first chunk, keeping it open, as a parent reading only the other one does. */
  readonly stalled?: "stdout" | "stderr";
  readonly env?: Readonly<Record<string, string>>;
  readonly unset?: readonly string[];
}

function run(
  argv: readonly string[],
  { merged = false, closed, openStdin = false, stalled, env = {}, unset = [] }: RunOptions = {},
): Spawned {
  const node = [process.execPath, fixture, ...argv];
  const options: SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, StdioPipe> = {
    stdio: ["pipe", "pipe", "pipe"],
    env: Object.fromEntries(
      Object.entries({ ...process.env, ...env }).filter(([name]) => !unset.includes(name)),
    ),
  };
  const child = merged
    ? spawn("sh", ["-c", 'exec "$@" 2>&1', "sh", ...node], options)
    : spawn(node[0] ?? "node", node.slice(1), options);
  if (!openStdin) child.stdin.end();
  if (closed) child[closed].destroy();
  let stdout = "";
  let stderr = "";
  const waiting: { text: string; resolve: () => void }[] = [];
  child.stdout.on("data", (chunk: Buffer) => {
    if (stalled === "stdout") child.stdout.pause();
    stdout += chunk;
  });
  child.stderr.on("data", (chunk: Buffer) => {
    if (stalled === "stderr") child.stderr.pause();
    stderr += chunk;
    for (const each of waiting) if (stderr.includes(each.text)) each.resolve();
  });
  const ending = (stream: Readable) => new Promise((resolve) => stream.on("close", resolve));
  // A stalled stream is never read to its end, so only the exit and the other stream tell that the call is over.
  const ended = Promise.all([
    new Promise<number | null>((resolve, reject) => {
      child.on("error", reject);
      child.on("exit", resolve);
    }),
    stalled === "stdout" ? undefined : ending(child.stdout),
    stalled === "stderr" ? undefined : ending(child.stderr),
  ]).then(([exitCode]): Ended => ({ exitCode, stdout, stderr }));
  return {
    child,
    ended,
    logged: (text) =>
      new Promise((resolve) => {
        if (stderr.includes(text)) resolve();
        else waiting.push({ text, resolve });
      }),
  };
}

test("under 2>&1 a call writes its logs, then the Framework Line, then the data", async () => {
  const { exitCode, stdout } = await run(["list"], { merged: true }).ended;
  expect(exitCode).toBe(0);
  const lines = stdout.split("\n");
  expect(lines.map((line) => line.slice(0, 12))).toEqual([
    "fetching ---",
    '{"next":{"co',
    '["aaaaaaaaaa',
    "",
  ]);
});

test("with stdout closed a call prints no stack and exits 0", async () => {
  const { exitCode, stderr } = await run(["list"], { closed: "stdout" }).ended;
  expect(exitCode).toBe(0);
  expect(stderr).not.toMatch(/EPIPE|at /);
});

test("with stderr closed a call exits 0", async () => {
  expect((await run(["list"], { closed: "stderr" }).ended).exitCode).toBe(0);
});

test("a not-found failure with stderr closed still exits 3", async () => {
  expect((await run(["show"], { closed: "stderr" }).ended).exitCode).toBe(3);
});

test("a not-found failure with stdout closed prints its Error Line and exits 3", async () => {
  const { exitCode, stderr } = await run(["show"], { closed: "stdout" }).ended;
  expect(exitCode).toBe(3);
  expect(stderr).toMatch(/^\{"error":\{"code":"NOT_FOUND"/);
});

testWithSignals(
  "a first SIGINT to a command ignoring it exits 130 after the grace, its resources disposed, with no Error Line",
  async () => {
    const call = run(["wait"]);
    await call.logged("ready");
    call.child.kill("SIGINT");
    const { exitCode, stdout, stderr } = await call.ended;
    expect(exitCode).toBe(130);
    expect(stdout).toBe("");
    expect(stderr).toBe("ready\naborted\ndisposed\n");
  },
);

testWithSignals("a second SIGINT exits 130 at once, skipping dispose", async () => {
  const call = run(["wait"]);
  await call.logged("ready");
  call.child.kill("SIGINT");
  await call.logged("aborted");
  call.child.kill("SIGINT");
  const { exitCode, stderr } = await call.ended;
  expect(exitCode).toBe(130);
  expect(stderr).toBe("ready\naborted\n");
});

testWithSignals(
  "a second signal exits at once with its own code, whatever the first was",
  async () => {
    const call = run(["wait"]);
    await call.logged("ready");
    call.child.kill("SIGINT");
    await call.logged("aborted");
    call.child.kill("SIGTERM");
    const { exitCode, stderr } = await call.ended;
    expect(exitCode).toBe(143);
    expect(stderr).toBe("ready\naborted\n");
  },
);

testWithSignals(
  "SIGTERM while a job waits ends at once with its latest status, next and exit 0, its resources disposed",
  async () => {
    const call = run(["pending"]);
    await call.logged("checked");
    const sent = Date.now();
    call.child.kill("SIGTERM");
    const { exitCode, stdout, stderr } = await call.ended;
    expect(Date.now() - sent).toBeLessThan(ABORT_GRACE_MS);
    expect(exitCode).toBe(0);
    expect(stdout).toBe('{"state":"running"}\n');
    expect(stderr).toBe('checked\ndisposed\n{"next":{"command":"fixture pending"}}\n');
  },
);

testWithSignals("SIGTERM exits 143 after the grace", async () => {
  const call = run(["wait"]);
  await call.logged("ready");
  call.child.kill("SIGTERM");
  expect((await call.ended).exitCode).toBe(143);
});

const SLOW_MS = 10_000;

test(
  "a log nobody reads cannot hold back the data for good: stdout is written past the flush grace",
  async () => {
    const { exitCode, stdout } = await run(["flood"], { stalled: "stderr" }).ended;
    expect([exitCode, stdout]).toEqual([0, '"done"\n']);
  },
  SLOW_MS,
);

test(
  "data its caller stops reading cannot hold the call for good: it exits past the flush grace",
  async () => {
    const { exitCode, stdout } = await run(["spill"], { stalled: "stdout" }).ended;
    expect(exitCode).toBe(0);
    expect(stdout.startsWith('"---')).toBe(true);
  },
  SLOW_MS,
);

testWithSignals(
  "SIGTERM while the data waits on a log nobody reads ends the call with 143",
  async () => {
    const call = run(["flood"], { stalled: "stderr" });
    await call.logged("-");
    call.child.kill("SIGTERM");
    const { exitCode, stdout } = await call.ended;
    expect([exitCode, stdout]).toEqual([143, ""]);
  },
);

testWithSignals(
  "SIGTERM ends a call still reading --input - from a stdin that never ends",
  async () => {
    const call = run(["echo", "--input", "-"], {
      openStdin: true,
      env: { FIXTURE_SAY_STARTED: "1" },
    });
    await call.logged("started");
    call.child.kill("SIGTERM");
    expect((await call.ended).exitCode).toBe(143);
  },
);

test(
  "main ends the process with the call's exit code, though a dispose past its grace keeps a timer",
  async () => {
    const { exitCode, stdout, stderr } = await run(["linger"]).ended;
    expect([exitCode, stdout]).toEqual([0, '"done"\n']);
    expect(stderr).toBe('Resource "leaky" was not disposed within 2000 ms; moving on.\n');
  },
  SLOW_MS,
);

test("main with no HOME in the environment finds the config folder under the user's home", async () => {
  const userHome = process.platform === "win32" ? process.env.USERPROFILE : userInfo().homedir;
  if (userHome === undefined) throw new Error("expected USERPROFILE on Windows, got none");
  const { ended } = run(["config-dir"], { unset: ["HOME", "XDG_CONFIG_HOME"] });
  const { exitCode, stdout } = await ended;
  expect(exitCode).toBe(0);
  expect(JSON.parse(stdout)).toBe(join(userHome, ".config", "fixture"));
});
