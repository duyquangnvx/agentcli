import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand } from "../src/index.ts";
import { testDenyingByMode } from "./platform.ts";

const DEADLINE_MS = 50;

const upload = defineCommand({
  description: "Upload a photo.",
  input: z.object({ photo: z.string().describe("Path to the photo") }),
  output: z.number(),
  positionals: ["photo"],
  effect: "write",
  examples: [{ input: { photo: "cat.jpg" } }],
  async plan(input, ctx) {
    return { photo: await ctx.openFile(input.photo) };
  },
  async apply({ photo }, ctx) {
    const form = new FormData();
    form.append("source", photo);
    const response = await ctx.fetch("https://api.example.com/me/photos", {
      method: "POST",
      body: form,
      timeoutMs: DEADLINE_MS,
    });
    return response.status;
  },
});

const cli = createCli({ name: "fb", version: "1.0.0", commands: { upload } });

const scratch = (): Promise<string> => mkdtemp(join(tmpdir(), "agentcli-upload-"));

async function fileNamed(name: string, bytes: number): Promise<string> {
  const path = join(await scratch(), name);
  await writeFile(path, Buffer.alloc(bytes, 1));
  return path;
}

const photoOf = (bytes: number): Promise<string> => fileNamed("cat.jpg", bytes);

test("an opened file goes out as a FormData part named after the file, with its size", async () => {
  const path = await photoOf(10);
  const sent: { name: string; size: number }[] = [];
  const server: typeof fetch = async (_input, init) => {
    const body = init?.body;
    const part = body instanceof FormData ? body.get("source") : null;
    if (part instanceof File) sent.push({ name: part.name, size: part.size });
    return new Response("{}", { status: 200 });
  };
  const r = await cli.run(["upload", path], { fetch: server });
  expect(r.data).toBe(200);
  expect(sent).toEqual([{ name: "cat.jpg", size: 10 }]);
});

const neverCalled: typeof fetch = async () => {
  throw new Error("fetch must not be called");
};

test.each([[[]], [["--dry-run"]]])(
  "a missing path fails exit 2 FILE_NOT_FOUND naming it, without fetching: %j",
  async (flags) => {
    const path = join(await scratch(), "missing.jpg");
    const r = await cli.run(["upload", path, ...flags], { fetch: neverCalled });
    expect(r.exitCode).toBe(2);
    expect(r.error).toMatchObject({
      code: "FILE_NOT_FOUND",
      message: expect.stringContaining(path),
    });
  },
);

test("a directory fails exit 2 NOT_A_FILE naming it", async () => {
  const dir = await scratch();
  const r = await cli.run(["upload", dir], { fetch: neverCalled });
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({ code: "NOT_A_FILE", message: expect.stringContaining(dir) });
});

testDenyingByMode(
  "a file that cannot be read fails exit 5 FILE_ACCESS_DENIED naming it",
  async () => {
    const path = await photoOf(10);
    await chmod(path, 0o000);
    const r = await cli.run(["upload", path], { fetch: neverCalled });
    expect(r.exitCode).toBe(5);
    expect(r.error).toMatchObject({
      code: "FILE_ACCESS_DENIED",
      message: expect.stringContaining(path),
    });
  },
);

const SERVER_DELAY_MS = 300;

const slowServer: typeof fetch = (_input, init) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(new Response("{}", { status: 200 })), SERVER_DELAY_MS);
    init?.signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(init.signal?.reason);
    });
  });

test("a large body gets time to go out on top of the deadline; a small one does not", async () => {
  const large = await cli.run(["upload", await photoOf(512 * 1024)], { fetch: slowServer });
  expect(large.data).toBe(200);
  const small = await cli.run(["upload", await photoOf(10)], { fetch: slowServer });
  expect(small.error?.code).toBe("UNANSWERED");
});

test("a real fetch sends an opened file with a Content-Length, not chunked", async () => {
  const seen: { length?: string | undefined; chunked?: string | undefined; received: number }[] =
    [];
  const server = createServer((request, response) => {
    let received = 0;
    request.on("data", (chunk: Buffer) => {
      received += chunk.length;
    });
    request.on("end", () => {
      seen.push({
        length: request.headers["content-length"],
        chunked: request.headers["transfer-encoding"],
        received,
      });
      response.end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The server has no port.");

  const send = defineCommand({
    description: "Upload a photo to a URL.",
    input: z.object({
      photo: z.string().describe("Path to the photo"),
      url: z.string().describe("Where to send it"),
    }),
    output: z.number(),
    effect: "write",
    examples: [{ input: { photo: "cat.jpg", url: "http://localhost/" } }],
    plan: async (input, ctx) => ({ url: input.url, file: await ctx.openFile(input.photo) }),
    async apply({ url, file }, ctx) {
      const form = new FormData();
      form.append("source", file);
      return (await ctx.fetch(url, { method: "POST", body: form })).status;
    },
  });
  const real = createCli({ name: "fb", version: "1", commands: { send } });
  const bytes = 64 * 1024;
  try {
    const r = await real.run([
      "send",
      "--photo",
      await photoOf(bytes),
      "--url",
      `http://127.0.0.1:${address.port}/photos`,
    ]);
    expect(r.data).toBe(200);
  } finally {
    server.close();
  }
  expect(seen).toHaveLength(1);
  expect(seen[0]?.chunked).toBeUndefined();
  expect(Number(seen[0]?.length)).toBe(seen[0]?.received);
  expect(seen[0]?.received).toBeGreaterThan(bytes);
});

test("a dry run prints the opened file's name, size and type", async () => {
  const r = await cli.run(["upload", await photoOf(10), "--dry-run"], { fetch: neverCalled });
  expect(JSON.parse(r.stdout)).toEqual({
    photo: { name: "cat.jpg", size: 10, type: "image/jpeg" },
  });
});

test.each([
  ["scan.PDF", "application/pdf"],
  ["clip.mov", "video/quicktime"],
  ["logo.svg", "image/svg+xml"],
  ["notes.md", "text/markdown"],
  ["backup.tar.gz", "application/gzip"],
  ["data.bin", ""],
  ["README", ""],
  [".png", ""],
  ["odd.constructor", ""],
])("an opened %s has type %j", async (name, type) => {
  const r = await cli.run(["upload", await fileNamed(name, 3), "--dry-run"], {
    fetch: neverCalled,
  });
  expect(JSON.parse(r.stdout)).toEqual({ photo: { name, size: 3, type } });
});

test("--fields photo.name projects a field of an opened file", async () => {
  const r = await cli.run(["upload", await photoOf(10), "--dry-run", "--fields", "photo.name"], {
    fetch: neverCalled,
  });
  expect(JSON.parse(r.stdout)).toEqual({ photo: { name: "cat.jpg" } });
});
