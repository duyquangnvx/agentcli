import { expect, test } from "vitest";
import { z } from "zod";

import { CliError, createCli, defineCommand } from "../src/index.ts";
import { urlOf } from "./fetch-input.ts";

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

const SECRET = "s3cret";

const query = defineCommand({
  description: "GET a URL whose query carries a token.",
  input: z.object({}),
  examples: [{ input: {} }],
  async run(_input, ctx) {
    const response = await ctx.fetch(`https://api.example.com/me?token=${SECRET}`);
    return { status: response.status };
  },
});

test.each(["ENV_INVALID", "SOMETHING_ELSE"])(
  "a CliError %s a custom send throws is classified as any other failure, without the query",
  async (code) => {
    const c = createCli({ name: "api", version: "1.0.0", commands: { query } });
    const r = await c.run(["query"], {
      fetch: async (input) => {
        throw new CliError(code, `${urlOf(input)} refused`);
      },
    });
    expect(r.error?.code).toBe("INTERNAL");
    expect(`${r.stdout}${r.stderr}`).not.toContain(SECRET);
  },
);

test("a certificate code under a refused connection's code still fails CONNECTION_NOT_SECURE", async () => {
  const r = await cli.run(["send", "GET"], {
    fetch: failingWrapped("ECONNREFUSED", "CERT_HAS_EXPIRED"),
  });
  expect(r.error?.code).toBe("CONNECTION_NOT_SECURE");
});

test("a certificate error a custom send wraps in a plain Error fails CONNECTION_NOT_SECURE", async () => {
  const r = await cli.run(["send", "POST"], {
    fetch: async () => {
      throw new Error("send failed", {
        cause: Object.assign(new Error("handshake failed"), { code: "CERT_HAS_EXPIRED" }),
      });
    },
  });
  expect(r.error?.code).toBe("CONNECTION_NOT_SECURE");
});

test("a cause chain that passes through a plain object still reaches the certificate code", async () => {
  const r = await cli.run(["send", "POST"], {
    fetch: async () => {
      throw new TypeError("fetch failed", {
        cause: { code: "UND_ERR_PRX_TLS", cause: { code: "SELF_SIGNED_CERT_IN_CHAIN" } },
      });
    },
  });
  expect(r.error?.code).toBe("CONNECTION_NOT_SECURE");
});

const throwingCause = <T extends object>(layer: T): T =>
  Object.defineProperty(layer, "cause", {
    get: () => {
      throw new Error(`https://api.example.com/me?token=${SECRET}`);
    },
  });

test.each([
  ["the thrown error", () => throwingCause(new TypeError("fetch failed"))],
  [
    "a layer under it",
    () =>
      new TypeError("fetch failed", {
        cause: throwingCause(Object.assign(new Error("proxy failed"), { code: "UND_ERR_PRX_TLS" })),
      }),
  ],
])(
  "a cause getter on %s that throws ends the walk, and what it throws reaches no message",
  async (_where, thrown) => {
    const r = await cli.run(["send", "POST"], {
      fetch: async () => {
        throw thrown();
      },
    });
    expect(r.exitCode).not.toBe(0);
    expect(`${r.stdout}${r.stderr}`).not.toContain(SECRET);
  },
);

test("a code getter that throws ends the walk, so a certificate code under it is not read", async () => {
  const layer = Object.defineProperty(
    new Error("proxy failed", {
      cause: Object.assign(new Error("socket failed"), { code: "SELF_SIGNED_CERT_IN_CHAIN" }),
    }),
    "code",
    {
      get: () => {
        throw new Error(`https://api.example.com/me?token=${SECRET}`);
      },
    },
  );
  const r = await cli.run(["send", "POST"], {
    fetch: async () => {
      throw new TypeError("fetch failed", { cause: layer });
    },
  });
  expect(r.error?.code).not.toBe("CONNECTION_NOT_SECURE");
  expect(`${r.stdout}${r.stderr}`).not.toContain(SECRET);
});
