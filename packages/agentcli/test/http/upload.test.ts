import type { IncomingMessage, ServerResponse } from "node:http";

import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand } from "../../src/index.ts";
import { withServer } from "../local-server.ts";
import { apiOn, cliOn } from "./api.ts";

interface Received {
  readonly line: string;
  readonly contentType: string | undefined;
  readonly text: string;
}

type Route = (request: IncomingMessage, response: ServerResponse) => boolean;

const recording = async <T>(
  use: (origin: string) => Promise<T>,
  route: Route = () => false,
): Promise<{ readonly result: T; readonly received: readonly Received[] }> => {
  const received: Received[] = [];
  const result = await withServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({
        line: `${request.method} ${request.url}`,
        contentType: request.headers["content-type"],
        text: Buffer.concat(chunks).toString(),
      });
      if (!route(request, response)) response.end("{}");
    });
  }, use);
  return { result, received };
};

test("a Blob body is sent as its bytes, with Blob.type as its content-type", async () => {
  const body = new Blob(["\u0089PNG bytes"], { type: "image/png" });

  const { result, received } = await recording((origin) =>
    cliOn({ baseUrl: origin }, { method: "PUT", body }).run(["get", "/assets/logo"]),
  );

  expect(result.exitCode).toBe(0);
  expect(received).toEqual([
    { line: "PUT /assets/logo", contentType: "image/png", text: "\u0089PNG bytes" },
  ]);
});

test("a Blob with no type is sent as application/octet-stream, as RFC 9110 has an unknown type", async () => {
  const body = new Blob(["raw"]);

  const { received } = await recording((origin) =>
    cliOn({ baseUrl: origin }, { method: "POST", body }).run(["get", "/raw"]),
  );

  expect(received.map((each) => each.contentType)).toEqual(["application/octet-stream"]);
});

test("a FormData body is sent as multipart/form-data with its boundary, over a content-type in the API's headers", async () => {
  const body = new FormData();
  body.append("title", "v1");
  body.append("file", new File(["logo bytes"], "logo.png", { type: "image/png" }));

  const { received } = await recording((origin) =>
    cliOn(
      { baseUrl: origin, headers: { "Content-Type": "application/json" } },
      { method: "POST", body },
    ).run(["get", "/uploads"]),
  );

  const [sent] = received;
  const parts = await new Response(sent?.text, {
    headers: { "content-type": sent?.contentType ?? "" },
  }).formData();
  const file = parts.get("file");
  if (!(file instanceof File))
    throw new Error(`Expected the part "file" to be a File, got ${typeof file}.`);
  expect(sent?.contentType).toMatch(/^multipart\/form-data; boundary=/u);
  expect([parts.get("title"), file.name, file.type, await file.text()]).toEqual([
    "v1",
    "logo.png",
    "image/png",
    "logo bytes",
  ]);
});

const redirecting =
  (status: number): Route =>
  (request, response) => {
    if (request.url !== "/old") return false;
    response.writeHead(status, { location: "/new" });
    response.end();
    return true;
  };

test("a PUT's 307 resends a Blob body with its content-type, as it can be read again", async () => {
  const body = new Blob(["v2 bytes"], { type: "text/plain" });

  const { result, received } = await recording(
    (origin) => cliOn({ baseUrl: origin }, { method: "PUT", body }).run(["get", "/old"]),
    redirecting(307),
  );

  expect(result.exitCode).toBe(0);
  expect(received).toEqual([
    { line: "PUT /old", contentType: "text/plain", text: "v2 bytes" },
    { line: "PUT /new", contentType: "text/plain", text: "v2 bytes" },
  ]);
});

test("a PUT's 307 resends a FormData body, as it can be read again", async () => {
  const body = new FormData();
  body.append("title", "v1");

  const { result, received } = await recording(
    (origin) => cliOn({ baseUrl: origin }, { method: "PUT", body }).run(["get", "/old"]),
    redirecting(307),
  );

  expect(result.exitCode).toBe(0);
  expect(received.map(({ line, contentType, text }) => [line, contentType, text])).toEqual([
    [
      "PUT /old",
      expect.stringMatching(/^multipart\/form-data; boundary=/u),
      expect.stringContaining("v1"),
    ],
    [
      "PUT /new",
      expect.stringMatching(/^multipart\/form-data; boundary=/u),
      expect.stringContaining("v1"),
    ],
  ]);
});

test("find sends a Blob body as request does", async () => {
  const body = new Blob(["query bytes"], { type: "text/plain" });

  const { result, received } = await recording((origin) =>
    cliOn({ baseUrl: origin }, { method: "POST", body, idempotent: true }).run(["find", "/search"]),
  );

  expect(result.data).toEqual({ found: true, body: {} });
  expect(received).toEqual([
    { line: "POST /search", contentType: "text/plain", text: "query bytes" },
  ]);
});

test("a 303 to an idempotent POST of a FormData follows as a GET with no body and no content-type", async () => {
  const body = new FormData();
  body.append("title", "v1");

  const { result, received } = await recording(
    (origin) =>
      cliOn({ baseUrl: origin }, { method: "POST", body, idempotent: true }).run(["get", "/old"]),
    redirecting(303),
  );

  expect(result.exitCode).toBe(0);
  expect(received.map(({ line, contentType, text }) => [line, contentType, text])).toEqual([
    [
      "POST /old",
      expect.stringMatching(/^multipart\/form-data; boundary=/u),
      expect.stringContaining("v1"),
    ],
    ["GET /new", undefined, ""],
  ]);
});

const uploading = (origin: string) => {
  const api = apiOn({ baseUrl: origin });
  const upload = defineCommand({
    description: "Upload a note's attachment to Acme.",
    effect: "write",
    target: "path",
    input: z.object({ path: z.templateLiteral(["/", z.string()]).describe("The path") }),
    positionals: ["path"],
    output: z.unknown(),
    uses: { api },
    examples: [{ input: { path: "/uploads" } }],
    plan: ({ path }) => {
      const body = new FormData();
      body.append("title", "v1");
      body.append("file", new File(["logo bytes"], "logo.png", { type: "image/png" }));
      return { method: "POST" as const, path, body };
    },
    apply: (call, ctx) => ctx.api.request({ ...call, output: z.unknown() }),
  });
  return createCli({ name: "acme", version: "1.0.0", commands: { upload } });
};

test("a dry run of an upload prints the FormData its plan returns as its parts and sends nothing, and the call sends it", async () => {
  const { result, received } = await recording(async (origin) => {
    const cli = uploading(origin);
    return [
      await cli.run(["upload", "/uploads", "--dry-run"]),
      await cli.run(["upload", "/uploads"]),
    ];
  });

  const [dry, sent] = result;
  expect(dry?.stdout).toBe(
    '{"method":"POST","path":"/uploads","body":[{"name":"title","value":"v1"},{"name":"file","value":{"name":"logo.png","size":10,"type":"image/png"}}]}',
  );
  expect(sent?.exitCode).toBe(0);
  expect(received.map((each) => each.line)).toEqual(["POST /uploads"]);
  expect(received[0]?.text).toContain("logo bytes");
});
