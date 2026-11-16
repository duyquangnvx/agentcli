import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { z } from "zod";
import { createCli, defineCommand } from "../src/index.ts";

const upload = defineCommand({
  description: "Upload a photo.",
  input: z.object({ photo: z.string().describe("Path to the photo") }),
  positionals: ["photo"],
  examples: [{ input: { photo: "cat.jpg" } }],
  effect: "write",
  async plan(input, ctx) {
    return { photo: await ctx.openFile(input.photo) };
  },
  async apply({ photo }, ctx) {
    const form = new FormData();
    form.append("source", photo);
    const response = await ctx.fetch("https://api.example.com/me/photos", {
      method: "POST",
      body: form,
      timeoutMs: 50,
    });
    return response.status;
  },
});

const cli = createCli({ name: "fb", version: "1.0.0", commands: { upload } });

async function photoOf(bytes: number): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "agentcli-upload-"));
  const path = join(dir, "cat.jpg");
  await writeFile(path, Buffer.alloc(bytes, 1));
  return path;
}

test("an opened file goes out as a FormData part named after the file", async () => {
  const path = await photoOf(10);
  const sent: { name: string; size: number }[] = [];
  const fake: typeof fetch = async (_input, init) => {
    const body = init?.body;
    const part = body instanceof FormData ? body.get("source") : null;
    if (part instanceof File) sent.push({ name: part.name, size: part.size });
    return new Response("{}", { status: 200 });
  };
  const r = await cli.run(["upload", path], { fetch: fake });
  expect(r.data).toBe(200);
  expect(sent).toEqual([{ name: "cat.jpg", size: 10 }]);
});

const neverCalled: typeof fetch = async () => {
  throw new Error("fetch must not be called");
};

test("a missing path fails as FILE_NOT_FOUND naming it, dry run included", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentcli-upload-"));
  const path = join(dir, "missing.jpg");
  for (const argv of [
    ["upload", path],
    ["upload", path, "--dry-run"],
  ]) {
    const r = await cli.run(argv, { fetch: neverCalled });
    expect(r.exitCode).toBe(2);
    expect(r.error).toMatchObject({
      code: "FILE_NOT_FOUND",
      message: expect.stringContaining(path),
    });
  }
});

test("a directory fails as NOT_A_FILE naming it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agentcli-upload-"));
  const r = await cli.run(["upload", dir], { fetch: neverCalled });
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "NOT_A_FILE",
    message: expect.stringContaining(dir),
  });
});

const SERVER_DELAY_MS = 300;

const slowServer: typeof fetch = (_input, init) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(new Response("{}", { status: 200 })), SERVER_DELAY_MS);
    init?.signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(init.signal?.reason);
    });
  });

test("a large body gets time to go out on top of timeoutMs; a small one does not", async () => {
  const large = await cli.run(["upload", await photoOf(512 * 1024)], {
    fetch: slowServer,
  });
  expect(large.data).toBe(200);
  const small = await cli.run(["upload", await photoOf(10)], {
    fetch: slowServer,
  });
  expect(small.error?.code).toBe("UNANSWERED");
});

test("a real fetch sends an opened file with a Content-Length", async () => {
  const { createServer } = await import("node:http");
  const seen: { length?: string; chunked?: string; received: number }[] = [];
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
  if (address === null || typeof address === "string") throw new Error("no port");

  const send = defineCommand({
    description: "Upload a photo to a URL.",
    input: z.object({
      photo: z.string().describe("Path to the photo"),
      url: z.string().describe("Where to send it"),
    }),
    examples: [{ input: { photo: "cat.jpg", url: "http://localhost/" } }],
    effect: "write",
    plan: async (input, ctx) => ({
      ...input,
      file: await ctx.openFile(input.photo),
    }),
    async apply({ url, file }, ctx) {
      const form = new FormData();
      form.append("source", file);
      return (await ctx.fetch(url, { method: "POST", body: form })).status;
    },
  });
  const real = createCli({ name: "fb", version: "1", commands: { send } });
  try {
    const r = await real.run([
      "send",
      "--photo",
      await photoOf(64 * 1024),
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
  expect(seen[0]?.received).toBeGreaterThan(64 * 1024);
});

test("a dry run prints the opened file's name, size and type", async () => {
  const r = await cli.run(["upload", await photoOf(10), "--dry-run"], { fetch: neverCalled });
  expect(JSON.parse(r.stdout)).toEqual({ photo: { name: "cat.jpg", size: 10, type: "" } });
});

test("a Blob in an array prints its size and type, on a TTY too", async () => {
  const blobs = defineCommand({
    description: "Show some blobs.",
    input: z.object({}),
    examples: [{ input: {} }],
    effect: "read",
    run: async () => ({ parts: [new Blob(["hello"], { type: "text/plain" })] }),
  });
  const shown = createCli({ name: "fb", version: "1", commands: { blobs } });
  const expected = { parts: [{ size: 5, type: "text/plain" }] };
  expect(JSON.parse((await shown.run(["blobs"])).stdout)).toEqual(expected);
  expect(JSON.parse((await shown.run(["blobs"], { isTTY: true })).stdout)).toEqual(expected);
});

test("--fields projects a field of an opened file", async () => {
  const r = await cli.run(["upload", await photoOf(10), "--dry-run", "--fields", "photo.name"], {
    fetch: neverCalled,
  });
  expect(JSON.parse(r.stdout)).toEqual({ photo: { name: "cat.jpg" } });
});
