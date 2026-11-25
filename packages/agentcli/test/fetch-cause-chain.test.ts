import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand } from "../src/index.ts";

const send = defineCommand({
  description: "Send a request with any method.",
  input: z.object({ method: z.string().describe("HTTP method") }),
  positionals: ["method"],
  examples: [{ input: { method: "POST" } }],
  async run(input, ctx) {
    const response = await ctx.fetch("https://api.example.com/me/feed", { method: input.method });
    return { status: response.status };
  },
});

const cli = createCli({ name: "api", version: "1.0.0", commands: { send } });

const failingWrapped =
  (outer: string, inner: string): typeof fetch =>
  async () => {
    throw new TypeError("fetch failed", {
      cause: Object.assign(new Error(`proxy failed: ${outer}`), {
        code: outer,
        cause: Object.assign(new Error(`socket failed: ${inner}`), { code: inner }),
      }),
    });
  };

test("a certificate that fails verification behind an HTTPS proxy fails CONNECTION_NOT_SECURE", async () => {
  const r = await cli.run(["send", "POST"], {
    fetch: failingWrapped("UND_ERR_PRX_TLS", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"),
  });
  expect(r.error).toMatchObject({ code: "CONNECTION_NOT_SECURE" });
});

test("a refused connection a dispatcher wraps fails UNAVAILABLE for a POST", async () => {
  const r = await cli.run(["send", "POST"], {
    fetch: failingWrapped("UND_ERR_PRX_TLS", "ECONNREFUSED"),
  });
  expect(r.error).toMatchObject({ code: "UNAVAILABLE", retryable: true });
});

test("a cause chain that loops on itself fails as a lost connection", async () => {
  const looping: typeof fetch = async () => {
    const inner: Error & { code?: string } = Object.assign(new Error("loop"), { code: "X" });
    Object.defineProperty(inner, "cause", { value: inner });
    throw new TypeError("fetch failed", { cause: inner });
  };
  const r = await cli.run(["send", "POST"], { fetch: looping });
  expect(r.error?.code).toBe("UNANSWERED");
});
