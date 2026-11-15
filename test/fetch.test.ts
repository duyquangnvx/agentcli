import { expect, test } from "vitest";
import { z } from "zod";
import { createCli, defineCommand } from "../src/index.js";

const URL_BASE = "https://api.example.com";

const get = defineCommand({
  description: "Fetch a resource.",
  input: z.object({ path: z.string().describe("Path to fetch") }),
  positionals: ["path"],
  examples: [{ input: { path: "/me" } }],
  async run(input, ctx) {
    const response = await ctx.fetch(`${URL_BASE}${input.path}`);
    return { status: response.status, body: await response.json() };
  },
});

const send = defineCommand({
  description: "Send a request with any method.",
  input: z.object({
    method: z.string().describe("HTTP method"),
    path: z.string().describe("Path to send to"),
  }),
  positionals: ["method", "path"],
  examples: [{ input: { method: "POST", path: "/me/feed" } }],
  async run(input, ctx) {
    const response = await ctx.fetch(`${URL_BASE}${input.path}`, {
      method: input.method,
      timeoutMs: 50,
    });
    return { status: response.status };
  },
});

const cli = createCli({
  name: "api",
  version: "1.0.0",
  commands: { get, send },
});

const refused: typeof fetch = async () => {
  throw new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect ECONNREFUSED"), {
      code: "ECONNREFUSED",
    }),
  });
};

const dropped: typeof fetch = async () => {
  throw new TypeError("fetch failed", {
    cause: Object.assign(new Error("other side closed"), {
      code: "UND_ERR_SOCKET",
    }),
  });
};

const status =
  (code: number, headers: Record<string, string> = {}): typeof fetch =>
  async () =>
    new Response("{}", { status: code, headers });

test("an answer returns to the command as a Response", async () => {
  const fake: typeof fetch = async () =>
    Response.json({ name: "Ann" }, { status: 200 });
  const r = await cli.run(["get", "/me"], { fetch: fake });
  expect(r.envelope?.data).toEqual({ status: 200, body: { name: "Ann" } });
});

test("no connection fails as UNAVAILABLE and retryable, even for a POST", async () => {
  const r = await cli.run(["send", "POST", "/me/feed"], { fetch: refused });
  expect(r.exitCode).toBe(4);
  expect(r.envelope?.error).toMatchObject({
    code: "UNAVAILABLE",
    retryable: true,
  });
});

test.each(["POST", "PATCH"])(
  "a dropped %s fails as UNANSWERED, not retryable, and says to check first",
  async (method) => {
    const r = await cli.run(["send", method, "/me/feed"], { fetch: dropped });
    expect(r.exitCode).toBe(1);
    expect(r.envelope?.error).toMatchObject({
      code: "UNANSWERED",
      retryable: false,
    });
    expect(r.envelope?.error?.hint).toMatch(/may have taken effect/);
  },
);

test.each(["GET", "HEAD", "OPTIONS", "PUT", "DELETE"])(
  "a dropped %s fails as UNAVAILABLE and retryable",
  async (method) => {
    const r = await cli.run(["send", method, "/me"], { fetch: dropped });
    expect(r.exitCode).toBe(4);
    expect(r.envelope?.error?.code).toBe("UNAVAILABLE");
  },
);

test.each([429, 503])(
  "a %i fails as UNAVAILABLE even for a POST, since the server refused it",
  async (code) => {
    const r = await cli.run(["send", "POST", "/me/feed"], {
      fetch: status(code),
    });
    expect(r.exitCode).toBe(4);
    expect(r.envelope?.error?.code).toBe("UNAVAILABLE");
  },
);

test("another 5xx is UNANSWERED for a POST and UNAVAILABLE for a GET", async () => {
  const post = await cli.run(["send", "POST", "/me/feed"], {
    fetch: status(502),
  });
  expect(post.envelope?.error?.code).toBe("UNANSWERED");
  const read = await cli.run(["send", "GET", "/me"], { fetch: status(500) });
  expect(read.envelope?.error?.code).toBe("UNAVAILABLE");
});

test("a 4xx returns to the command", async () => {
  const r = await cli.run(["send", "POST", "/me/feed"], {
    fetch: status(400),
  });
  expect(r.envelope?.data).toEqual({ status: 400 });
});

test("Retry-After as an HTTP date sets details.retryAt and the hint names it", async () => {
  const r = await cli.run(["send", "GET", "/me"], {
    fetch: status(429, { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" }),
  });
  expect(r.envelope?.error?.details).toEqual({
    retryAt: "2026-10-21T07:28:00.000Z",
  });
  expect(r.envelope?.error?.hint).toContain("2026-10-21T07:28:00.000Z");
});

test("Retry-After in seconds counts from now", async () => {
  const before = Date.now();
  const r = await cli.run(["send", "GET", "/me"], {
    fetch: status(503, { "retry-after": "120" }),
  });
  const { retryAt } = z
    .object({ retryAt: z.string() })
    .parse(r.envelope?.error?.details);
  const at = Date.parse(retryAt);
  expect(at).toBeGreaterThanOrEqual(before + 120_000);
  expect(at).toBeLessThanOrEqual(Date.now() + 120_000);
});

const abortable = (signal: AbortSignal | null | undefined) =>
  new Promise<never>((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason));
  });

test("a server that never answers fails at the deadline, by method", async () => {
  const silent: typeof fetch = async (_input, init) => abortable(init?.signal);
  const post = await cli.run(["send", "POST", "/me/feed"], { fetch: silent });
  expect(post.envelope?.error?.code).toBe("UNANSWERED");
  expect(post.envelope?.error?.message).toContain("50 ms");
  const read = await cli.run(["send", "GET", "/me"], { fetch: silent });
  expect(read.envelope?.error?.code).toBe("UNAVAILABLE");
});

test("a body that stalls fails at the deadline too", async () => {
  const stalls: typeof fetch = async (_input, init) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("{"));
          init?.signal?.addEventListener("abort", () =>
            controller.error(init.signal?.reason),
          );
        },
      }),
    );
  const r = await cli.run(["send", "POST", "/me/feed"], { fetch: stalls });
  expect(r.envelope?.error?.code).toBe("UNANSWERED");
});

test.each([
  ["refused", refused],
  ["dropped", dropped],
  ["a 502", status(502)],
  ["a 429", status(429)],
])(
  "a failure after %s names the path but never the query",
  async (_name, fake) => {
    const r = await cli.run(["send", "POST", "/me/feed?access_token=s3cret"], {
      fetch: fake,
    });
    expect(r.envelope?.error?.message).toContain(
      "POST https://api.example.com/me/feed",
    );
    expect(`${r.stdout}\n${r.stderr}`).not.toContain("s3cret");
  },
);

test("each request is sent exactly once", async () => {
  let calls = 0;
  const counting: typeof fetch = async () => {
    calls += 1;
    return new Response("{}", { status: 502 });
  };
  await cli.run(["send", "GET", "/me"], { fetch: counting });
  expect(calls).toBe(1);
});

test("the underlying error is kept as the cause", async () => {
  const seen: unknown[] = [];
  const catching = defineCommand({
    description: "Report the cause.",
    input: z.object({}),
    examples: [{ input: {} }],
    async run(_input, ctx) {
      try {
        await ctx.fetch(`${URL_BASE}/me`);
      } catch (error) {
        seen.push(error instanceof Error ? error.cause : undefined);
      }
      return null;
    },
  });
  const c = createCli({ name: "c", version: "1", commands: { catching } });
  await c.run(["catching"], { fetch: refused });
  expect(seen[0]).toBeInstanceOf(TypeError);
});

test("plan may only read: a POST from plan fails before it is sent, while apply sends it", async () => {
  const sent: string[] = [];
  const server: typeof fetch = async (input, init) => {
    sent.push(`${init?.method ?? "GET"} ${new URL(String(input)).pathname}`);
    return new Response("{}");
  };
  const cliPlanning = (planMethod: string) =>
    createCli({
      name: "api",
      version: "1.0.0",
      commands: {
        publish: defineCommand({
          description: "Publish a post.",
          input: z.object({}),
          examples: [{ input: {} }],
          effect: "write",
          async plan(_input, ctx) {
            await ctx.fetch(`${URL_BASE}/plan`, { method: planMethod });
            return {};
          },
          async apply(_changes, ctx) {
            await ctx.fetch(`${URL_BASE}/apply`, { method: "POST" });
            return null;
          },
        }),
      },
    });

  for (const argv of [["publish"], ["publish", "--dry-run"]]) {
    const blocked = await cliPlanning("post").run(argv, { fetch: server });
    expect(blocked.exitCode).toBe(1);
    expect(blocked.envelope?.error?.code).toBe("INTERNAL");
  }
  expect(sent).toEqual([]);

  await cliPlanning("GET").run(["publish"], { fetch: server });
  expect(sent).toEqual(["GET /plan", "POST /apply"]);
});
