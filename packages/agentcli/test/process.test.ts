import { type ChildProcessByStdio, spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const fixture = fileURLToPath(new URL("./fixtures/process-cli.ts", import.meta.url));

interface Ended {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface Spawned {
  readonly child: ChildProcessByStdio<null, Readable, Readable>;
  readonly ended: Promise<Ended>;
  /** Settles once stderr has printed `text`. */
  logged(text: string): Promise<void>;
}

/** `node fixture ...argv`, optionally under `sh -c '... 2>&1'`, with one stream's read end closed before it writes. */
function run(
  argv: readonly string[],
  { merged = false, closed }: { merged?: boolean; closed?: "stdout" | "stderr" } = {},
): Spawned {
  const node = [process.execPath, fixture, ...argv];
  const child = merged
    ? spawn("sh", ["-c", 'exec "$@" 2>&1', "sh", ...node], { stdio: ["ignore", "pipe", "pipe"] })
    : spawn(node[0] ?? "node", node.slice(1), { stdio: ["ignore", "pipe", "pipe"] });
  if (closed) child[closed].destroy();
  let stdout = "";
  let stderr = "";
  const waiting: { text: string; resolve: () => void }[] = [];
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk;
    for (const each of waiting) if (stderr.includes(each.text)) each.resolve();
  });
  const ended = new Promise<Ended>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
  });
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

test("a first SIGINT to a command ignoring it exits 130 after the grace, its resources disposed, with no Error Line", async () => {
  const call = run(["wait"]);
  await call.logged("ready");
  call.child.kill("SIGINT");
  const { exitCode, stdout, stderr } = await call.ended;
  expect(exitCode).toBe(130);
  expect(stdout).toBe("");
  expect(stderr).toBe("ready\naborted\ndisposed\n");
});

test("a second SIGINT exits 130 at once, skipping dispose", async () => {
  const call = run(["wait"]);
  await call.logged("ready");
  call.child.kill("SIGINT");
  await call.logged("aborted");
  call.child.kill("SIGINT");
  const { exitCode, stderr } = await call.ended;
  expect(exitCode).toBe(130);
  expect(stderr).toBe("ready\naborted\n");
});

test("SIGTERM exits 143 after the grace", async () => {
  const call = run(["wait"]);
  await call.logged("ready");
  call.child.kill("SIGTERM");
  expect((await call.ended).exitCode).toBe(143);
});
