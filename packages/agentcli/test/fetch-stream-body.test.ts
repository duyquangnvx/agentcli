import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand } from "../src/index.ts";
import { withServer } from "./local-server.ts";

const chunk = new TextEncoder().encode("chunk");

async function* chunks(): AsyncGenerator<Uint8Array> {
  yield chunk;
}

const bodies = {
  readable: () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk);
        controller.close();
      },
    }),
  iterable: () => chunks(),
  callable: () => Object.assign(() => undefined, { [Symbol.asyncIterator]: chunks }),
};

const upload = defineCommand({
  description: "POST a stream body, marked idempotent.",
  input: z.object({
    url: z.string().describe("Where to send it"),
    kind: z.enum(["readable", "iterable", "callable"]).describe("How the body streams"),
  }),
  positionals: ["url", "kind"],
  examples: [{ input: { url: "http://localhost/", kind: "readable" } }],
  async run(input, ctx) {
    const body = bodies[input.kind]();
    const response = await ctx.fetch(input.url, {
      method: "POST",
      body,
      duplex: "half",
      idempotent: true,
    });
    return { status: response.status, location: response.headers.get("location") };
  },
});

const cli = createCli({ name: "api", version: "1.0.0", commands: { upload } });

test.each([
  [307, "readable"],
  [308, "readable"],
  [307, "iterable"],
  [307, "callable"],
])(
  "an idempotent POST answered %i with a stream body (%s) returns the redirect to the command, since a stream cannot be resent",
  async (status, kind) => {
    let followed = 0;
    const r = await withServer(
      (request, response) => {
        if (request.url === "/new") followed += 1;
        request.resume();
        request.on("end", () => response.writeHead(status, { location: "/new" }).end());
      },
      (origin) => cli.run(["upload", `${origin}/old`, kind]),
    );
    expect(r.error).toBeUndefined();
    expect(r.data).toEqual({ status, location: "/new" });
    expect(followed).toBe(0);
  },
);
