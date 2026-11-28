import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";

import { expect, test } from "vitest";
import { z } from "zod";

import { type CtxFetch, createCli, defineCommand, type FetchInit } from "../src/index.ts";
import { urlOf } from "./fetch-input.ts";
import { type Handler, listening, withServer } from "./local-server.ts";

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

const DEADLINE_MS = 50;

const send = defineCommand({
  description: "Send a request with any method.",
  input: z.object({
    method: z.string().describe("HTTP method"),
    path: z.string().describe("Path to send to"),
    idempotent: z.boolean().optional().describe("Mark the request safe or unsafe to resend"),
  }),
  positionals: ["method", "path"],
  examples: [{ input: { method: "POST", path: "/me/feed" } }],
  async run({ idempotent, ...input }, ctx) {
    const response = await ctx.fetch(`${URL_BASE}${input.path}`, {
      method: input.method,
      timeoutMs: DEADLINE_MS,
      ...(idempotent === undefined ? {} : { idempotent }),
    });
    return { status: response.status };
  },
});

const cli = createCli({ name: "api", version: "1.0.0", commands: { get, send } });

/** What undici rejects with when the socket fails: a TypeError whose cause holds the errno code. */
const failingWith =
  (code: string): typeof fetch =>
  async () => {
    throw new TypeError("fetch failed", {
      cause: Object.assign(new Error(`socket failed: ${code}`), { code }),
    });
  };

const refused = failingWith("ECONNREFUSED");
const dropped = failingWith("UND_ERR_SOCKET");

const answering =
  (status: number, headers: Readonly<Record<string, string>> = {}): typeof fetch =>
  async () =>
    new Response("{}", { status, headers });

test("a server's answer returns to the command as a Response", async () => {
  const server: typeof fetch = async () => Response.json({ name: "Ann" }, { status: 200 });
  const r = await cli.run(["get", "/me"], { fetch: server });
  expect(r.data).toEqual({ status: 200, body: { name: "Ann" } });
});

test.each(["GET", "POST", "PATCH"])(
  "a refused connection fails exit 4 UNAVAILABLE and retryable for a %s",
  async (method) => {
    const r = await cli.run(["send", method, "/me/feed"], { fetch: refused });
    expect(r.exitCode).toBe(4);
    expect(r.error).toMatchObject({ code: "UNAVAILABLE", retryable: true });
  },
);

test.each(["POST", "PATCH"])(
  "a dropped connection on a %s fails exit 1 UNANSWERED, not retryable, and says to check first",
  async (method) => {
    const r = await cli.run(["send", method, "/me/feed"], { fetch: dropped });
    expect(r.exitCode).toBe(1);
    expect(r.error).toMatchObject({ code: "UNANSWERED", retryable: false });
    expect(r.error?.hint).toMatch(/may have taken effect/);
  },
);

test.each(["GET", "HEAD", "OPTIONS", "PUT", "DELETE"])(
  "a dropped connection on a %s fails exit 4 UNAVAILABLE, since resending it is safe",
  async (method) => {
    const r = await cli.run(["send", method, "/me"], { fetch: dropped });
    expect(r.exitCode).toBe(4);
    expect(r.error?.code).toBe("UNAVAILABLE");
  },
);

test.each(["POST", "PATCH"])(
  "a dropped connection on a %s marked idempotent fails exit 4 UNAVAILABLE, since re-running it is safe",
  async (method) => {
    const r = await cli.run(["send", method, "/me/feed", "--idempotent"], { fetch: dropped });
    expect(r.exitCode).toBe(4);
    expect(r.error).toMatchObject({ code: "UNAVAILABLE", retryable: true });
  },
);

test.each(["PUT", "DELETE"])(
  "a dropped connection on a %s marked not idempotent fails exit 1 UNANSWERED",
  async (method) => {
    const r = await cli.run(["send", method, "/me", "--no-idempotent"], { fetch: dropped });
    expect(r.exitCode).toBe(1);
    expect(r.error).toMatchObject({ code: "UNANSWERED", retryable: false });
  },
);

test.each([429, 503])(
  "a %i fails exit 4 UNAVAILABLE even for a POST, since the server turned it away",
  async (status) => {
    const r = await cli.run(["send", "POST", "/me/feed"], { fetch: answering(status) });
    expect(r.exitCode).toBe(4);
    expect(r.error).toMatchObject({ code: "UNAVAILABLE", retryable: true });
  },
);

test("another 5xx is UNANSWERED for a POST and UNAVAILABLE for a GET", async () => {
  const post = await cli.run(["send", "POST", "/me/feed"], { fetch: answering(502) });
  expect(post.exitCode).toBe(1);
  expect(post.error?.code).toBe("UNANSWERED");
  const read = await cli.run(["send", "GET", "/me"], { fetch: answering(500) });
  expect(read.exitCode).toBe(4);
  expect(read.error?.code).toBe("UNAVAILABLE");
});

test("another 5xx is UNAVAILABLE for a POST marked idempotent and UNANSWERED for a PUT marked not", async () => {
  const post = await cli.run(["send", "POST", "/me/feed", "--idempotent"], {
    fetch: answering(502),
  });
  expect(post.exitCode).toBe(4);
  expect(post.error?.code).toBe("UNAVAILABLE");
  const put = await cli.run(["send", "PUT", "/me", "--no-idempotent"], { fetch: answering(500) });
  expect(put.exitCode).toBe(1);
  expect(put.error?.code).toBe("UNANSWERED");
});

test("a 4xx other than 429 returns to the command", async () => {
  const r = await cli.run(["send", "POST", "/me/feed"], { fetch: answering(400) });
  expect(r.data).toEqual({ status: 400 });
});

test("Retry-After as an HTTP date sets details.retryAt and the hint names it", async () => {
  const r = await cli.run(["send", "GET", "/me"], {
    fetch: answering(429, { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" }),
  });
  expect(r.error?.details).toEqual({ retryAt: "2026-10-21T07:28:00.000Z" });
  expect(r.error?.hint).toContain("2026-10-21T07:28:00.000Z");
});

test("Retry-After in seconds counts from now", async () => {
  const before = Date.now();
  const r = await cli.run(["send", "GET", "/me"], {
    fetch: answering(503, { "retry-after": "120" }),
  });
  const { retryAt } = z.object({ retryAt: z.string() }).parse(r.error?.details);
  const at = Date.parse(retryAt);
  expect(at).toBeGreaterThanOrEqual(before + 120_000);
  expect(at).toBeLessThanOrEqual(Date.now() + 120_000);
});

const rejectOnAbort = (signal: AbortSignal | null | undefined): Promise<never> =>
  new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason));
  });

test("a server that never answers fails at the deadline, UNANSWERED for a POST and UNAVAILABLE for a GET", async () => {
  const silent: typeof fetch = async (_input, init) => rejectOnAbort(init?.signal);
  const post = await cli.run(["send", "POST", "/me/feed"], { fetch: silent });
  expect(post.error?.code).toBe("UNANSWERED");
  expect(post.error?.message).toContain(`${DEADLINE_MS} ms`);
  const read = await cli.run(["send", "GET", "/me"], { fetch: silent });
  expect(read.error?.code).toBe("UNAVAILABLE");
});

test("a body that stalls mid-stream fails at the deadline", async () => {
  const stalls: typeof fetch = async (_input, init) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("{"));
          init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
        },
      }),
    );
  const r = await cli.run(["send", "POST", "/me/feed"], { fetch: stalls });
  expect(r.error?.code).toBe("UNANSWERED");
});

const sendTo = createCli({
  name: "api",
  version: "1.0.0",
  commands: {
    send: defineCommand({
      description: "Send a request to a URL and read its body.",
      input: z.object({
        method: z.string().describe("HTTP method"),
        url: z.string().describe("Where to send it"),
        idempotent: z.boolean().optional().describe("Mark the request safe or unsafe to resend"),
        timeoutMs: z.number().int().positive().optional().describe("The request's deadline in ms"),
      }),
      positionals: ["method", "url"],
      examples: [{ input: { method: "GET", url: "http://localhost/" } }],
      async run({ idempotent, timeoutMs = DEADLINE_MS, ...input }, ctx) {
        const response = await ctx.fetch(input.url, {
          method: input.method,
          timeoutMs,
          ...(idempotent === undefined ? {} : { idempotent }),
        });
        return {
          status: response.status,
          location: response.headers.get("location"),
          url: response.url,
          redirected: response.redirected,
          clonedUrl: response.clone().url,
          sibling: new URL("sibling", response.url).href,
          body: await response.text(),
        };
      },
    }),
  },
});

test.each([
  ["before its headers", false],
  ["mid-body", true],
])("a real server that stalls %s fails at the deadline", async (_when, headersFirst) => {
  const r = await withServer(
    (_request, response) => {
      if (!headersFirst) return;
      response.writeHead(200, { "content-type": "text/plain" });
      response.write("partial");
    },
    (origin) => sendTo.run(["send", "POST", `${origin}/stall`]),
  );
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("UNANSWERED");
  expect(r.error?.message).toContain(`${DEADLINE_MS} ms`);
});

const SECRET = "s3cret";

const leaks = (r: { stdout: string; stderr: string }): boolean =>
  `${r.stdout}\n${r.stderr}`.includes(SECRET);

test.each([
  ["refused", refused],
  ["dropped", dropped],
  ["a 502", answering(502)],
  ["a 429", answering(429)],
])("a failure after %s names the method and path but never the query", async (_name, server) => {
  const r = await cli.run(["send", "POST", `/me/feed?access_token=${SECRET}`], { fetch: server });
  expect(r.error?.message).toContain(`POST ${URL_BASE}/me/feed`);
  expect(leaks(r)).toBe(false);
});

test("a URL fetch cannot send fails without printing its credentials or query", async () => {
  const r = await sendTo.run(["send", "GET", `http://me:${SECRET}@127.0.0.1:9/x?token=${SECRET}`]);
  expect(r.exitCode).toBe(1);
  expect(r.error?.message).toContain("GET http://127.0.0.1:9/x");
  expect(leaks(r)).toBe(false);
});

test("each request is sent exactly once", async () => {
  let calls = 0;
  const counting: typeof fetch = async () => {
    calls += 1;
    return new Response("{}", { status: 502 });
  };
  await cli.run(["send", "GET", "/me"], { fetch: counting });
  expect(calls).toBe(1);
});

test("the thrown error keeps the underlying error as its cause", async () => {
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

const publishing = (planMethod: string, planInit: FetchInit = {}) =>
  createCli({
    name: "api",
    version: "1.0.0",
    commands: {
      publish: defineCommand({
        description: "Publish a post.",
        input: z.object({}),
        output: z.null(),
        effect: "write",
        examples: [{ input: {} }],
        async plan(_input, ctx) {
          await ctx.fetch(`${URL_BASE}/plan?token=${SECRET}`, { ...planInit, method: planMethod });
          return {};
        },
        async apply(_changes, ctx) {
          await ctx.fetch(`${URL_BASE}/apply`, { method: "POST" });
          return null;
        },
      }),
    },
  });

const recording =
  (sent: string[]): typeof fetch =>
  async (input, init) => {
    sent.push(`${init?.method ?? "GET"} ${new URL(urlOf(input)).pathname}`);
    return new Response("{}");
  };

test.each([[["publish"]], [["publish", "--dry-run"]]])(
  "a POST from plan fails exit 1 UNSAFE_METHOD_IN_PLAN before it is sent: %j",
  async (argv) => {
    const sent: string[] = [];
    const r = await publishing("post").run(argv, { fetch: recording(sent) });
    expect(r.exitCode).toBe(1);
    expect(r.error).toMatchObject({
      code: "UNSAFE_METHOD_IN_PLAN",
      message: expect.stringContaining(`POST ${URL_BASE}/plan`),
    });
    expect(leaks(r)).toBe(false);
    expect(sent).toEqual([]);
  },
);

test("a POST marked idempotent from plan still fails UNSAFE_METHOD_IN_PLAN, since idempotent is not safe", async () => {
  const sent: string[] = [];
  const r = await publishing("POST", { idempotent: true }).run(["publish"], {
    fetch: recording(sent),
  });
  expect(r.error?.code).toBe("UNSAFE_METHOD_IN_PLAN");
  expect(sent).toEqual([]);
});

test("plan sends a method read as GET once and POST after as the GET it checked", async () => {
  const sent: string[] = [];
  const c = createCli({
    name: "api",
    version: "1.0.0",
    commands: {
      publish: defineCommand({
        description: "Publish a post.",
        input: z.object({}),
        output: z.null(),
        effect: "write",
        examples: [{ input: {} }],
        async plan(_input, ctx) {
          await ctx.fetch(`${URL_BASE}/plan`, shifting({}, "method", "GET", "POST"));
          return {};
        },
        async apply() {
          return null;
        },
      }),
    },
  });
  await c.run(["publish", "--dry-run"], { fetch: recording(sent) });
  expect(sent).toEqual(["GET /plan"]);
});

test("a GET from plan and a POST from apply are sent", async () => {
  const sent: string[] = [];
  const r = await publishing("GET").run(["publish"], { fetch: recording(sent) });
  expect(r.exitCode).toBe(0);
  expect(sent).toEqual(["GET /plan", "POST /apply"]);
});

test("a ctx.fetch kept from plan POSTs when apply calls it, as apply's phase allows", async () => {
  const sent: string[] = [];
  let kept: CtxFetch | undefined;
  const keeping = createCli({
    name: "api",
    version: "1.0.0",
    commands: {
      publish: defineCommand({
        description: "Publish a post.",
        input: z.object({}),
        output: z.null(),
        effect: "write",
        examples: [{ input: {} }],
        plan(_input, ctx) {
          kept = ctx.fetch;
          return {};
        },
        async apply() {
          await kept?.(`${URL_BASE}/apply`, { method: "POST" });
          return null;
        },
      }),
    },
  });
  const r = await keeping.run(["publish"], { fetch: recording(sent) });
  expect(r.exitCode).toBe(0);
  expect(sent).toEqual(["POST /apply"]);
});

const DISCARD_PORT = 9;

test.each([
  ["POST", 303, "/done"],
  ["PATCH", 307, `http://127.0.0.1:${DISCARD_PORT}/elsewhere`],
])(
  "a %s answered %i returns the redirect to the command unfollowed, since following could apply it twice",
  async (method, status, location) => {
    let followed = 0;
    const r = await withServer(
      (request, response) => {
        if (request.url === "/done") followed += 1;
        response.writeHead(status, { location });
        response.end();
      },
      (origin) => sendTo.run(["send", method, `${origin}/posts`]),
    );
    expect(r.exitCode).toBe(0);
    expect(r.data).toMatchObject({ status, location, redirected: false });
    expect(followed).toBe(0);
  },
);

test("a POST marked idempotent follows a redirect", async () => {
  const r = await withServer(
    (request, response) => {
      if (request.url === "/old") {
        response.writeHead(307, { location: "/new" });
        response.end();
        return;
      }
      response.end(`${request.method} ${request.url}`);
    },
    (origin) => sendTo.run(["send", "POST", `${origin}/old`, "--idempotent"]),
  );
  expect(r.data).toMatchObject({ status: 200, redirected: true, body: "POST /new" });
});

test("a PUT marked not idempotent returns the redirect to the command unfollowed", async () => {
  let followed = 0;
  const r = await withServer(
    (request, response) => {
      if (request.url === "/new") followed += 1;
      response.writeHead(307, { location: "/new" });
      response.end();
    },
    (origin) => sendTo.run(["send", "PUT", `${origin}/old`, "--no-idempotent"]),
  );
  expect(r.data).toMatchObject({ status: 307, location: "/new", redirected: false });
  expect(followed).toBe(0);
});

const shifting = <K extends "method" | "idempotent">(
  init: FetchInit,
  key: K,
  first: FetchInit[K],
  later: FetchInit[K],
): FetchInit => {
  let reads = 0;
  return Object.defineProperty({ ...init }, key, {
    enumerable: true,
    get: () => (reads++ === 0 ? first : later),
  });
};

const shiftingCli = (init: () => FetchInit) =>
  createCli({
    name: "api",
    version: "1.0.0",
    commands: {
      send: defineCommand({
        description: "Send a request whose init changes as it is read.",
        input: z.object({ url: z.string().describe("Where to send it") }),
        positionals: ["url"],
        examples: [{ input: { url: "http://localhost/" } }],
        async run(input, ctx) {
          const response = await ctx.fetch(input.url, init());
          return { status: response.status, redirected: response.redirected };
        },
      }),
    },
  });

const postThenGet = shiftingCli(() =>
  shifting({ timeoutMs: DEADLINE_MS }, "method", "POST", "GET"),
);

test("a method read as POST once and GET after is sent and classified as the POST it sent: its redirect is not followed", async () => {
  const seen: string[] = [];
  const r = await withServer(
    (request, response) => {
      seen.push(`${request.method} ${request.url}`);
      response.writeHead(307, { location: "/new" });
      response.end();
    },
    (origin) => postThenGet.run(["send", `${origin}/old`]),
  );
  expect(seen).toEqual(["POST /old"]);
  expect(r.data).toEqual({ status: 307, redirected: false });
});

test("a method read as POST once and GET after fails a 502 UNANSWERED, as the POST it sent", async () => {
  const r = await postThenGet.run(["send", `${URL_BASE}/me/feed`], { fetch: answering(502) });
  expect(r.error?.code).toBe("UNANSWERED");
});

test("idempotent read as false once and true after fails a POST's 502 UNANSWERED", async () => {
  const c = shiftingCli(() =>
    shifting({ method: "POST", timeoutMs: DEADLINE_MS }, "idempotent", false, true),
  );
  const r = await c.run(["send", `${URL_BASE}/me/feed`], { fetch: answering(502) });
  expect(r.error?.code).toBe("UNANSWERED");
});

test("a GET follows a redirect, and its Response keeps the final url and redirected", async () => {
  let origin = "";
  const r = await withServer(
    (request, response) => {
      if (request.url === "/old") {
        response.writeHead(301, { location: "/new/page" });
        response.end();
        return;
      }
      response.end("moved here");
    },
    (at) => {
      origin = at;
      return sendTo.run(["send", "GET", `${at}/old`]);
    },
  );
  expect(r.data).toEqual({
    status: 200,
    location: null,
    url: `${origin}/new/page`,
    redirected: true,
    clonedUrl: `${origin}/new/page`,
    sibling: `${origin}/new/sibling`,
    body: "moved here",
  });
});

test.each([
  [429, "UNAVAILABLE"],
  [503, "UNAVAILABLE"],
  [502, "UNANSWERED"],
])(
  "a %i whose body stalls is judged from its status and headers, without waiting for the body",
  async (status, code) => {
    const r = await withServer(
      (_request, response) => {
        response.writeHead(status, { "retry-after": "120" });
        response.write("partial");
      },
      (origin) => sendTo.run(["send", "POST", `${origin}/me/feed`]),
    );
    expect(r.error?.code).toBe(code);
    expect(r.error?.message).toContain(`answered ${status}`);
    if (code === "UNAVAILABLE") expect(r.error?.details).toHaveProperty("retryAt");
  },
);

test.each(["99999999999999999", "soon", "Thu, 99 Foo 2026 99:99:99 GMT"])(
  "a Retry-After of %s that names no time is ignored, and the 503 stays UNAVAILABLE",
  async (value) => {
    const r = await cli.run(["send", "GET", "/me"], {
      fetch: answering(503, { "retry-after": value }),
    });
    expect(r.exitCode).toBe(4);
    expect(r.error?.code).toBe("UNAVAILABLE");
    expect(r.error?.details).toBeUndefined();
  },
);

const fixtures = new URL("fixtures/", import.meta.url);

async function untrusted(): Promise<{ server: HttpsServer; reached: () => number }> {
  let reached = 0;
  const server = createHttpsServer(
    {
      key: await readFile(new URL("self-signed.key", fixtures)),
      cert: await readFile(new URL("self-signed.crt", fixtures)),
    },
    (_request, response) => {
      reached += 1;
      response.end("{}");
    },
  );
  return { server, reached: () => reached };
}

const TLS_HANDSHAKE_DEADLINE_MS = 10_000;
const REAL_TLS_TEST_MS = 20_000;
const tlsDeadline = ["--timeout-ms", String(TLS_HANDSHAKE_DEADLINE_MS)];

const NOT_SECURE_HINT =
  "Re-running is safe but fails the same way until the server's certificate verifies; check the URL, or the CA certificates this machine trusts.";

test("a server whose certificate fails verification fails exit 1 CONNECTION_NOT_SECURE before the request reaches it", async () => {
  const { server, reached } = await untrusted();
  let origin = "";
  const r = await listening(server, "https", (at) => {
    origin = at;
    return sendTo.run(["send", "POST", `${at}/me/feed`, ...tlsDeadline]);
  });
  expect(r.exitCode).toBe(1);
  expect(r.error).toMatchObject({
    code: "CONNECTION_NOT_SECURE",
    retryable: false,
    message: `POST ${origin}/me/feed failed: the connection could not be secured.`,
    hint: NOT_SECURE_HINT,
  });
  expect(reached()).toBe(0);
});

const redirectingToUntrusted: typeof fetch = async (_input, init) => {
  if (init?.redirect === "manual") {
    return new Response(null, { status: 307, headers: { location: "https://untrusted.test/" } });
  }
  throw new TypeError("fetch failed", {
    cause: Object.assign(new Error("self-signed certificate"), {
      code: "DEPTH_ZERO_SELF_SIGNED_CERT",
    }),
  });
};

test.each(["PUT", "DELETE"])(
  "a %s redirected to a server whose certificate fails verification fails CONNECTION_NOT_SECURE without saying nothing was sent",
  async (method) => {
    const r = await cli.run(["send", method, "/me/feed"], { fetch: redirectingToUntrusted });
    expect(r.error).toMatchObject({ code: "CONNECTION_NOT_SECURE", hint: NOT_SECURE_HINT });
    expect(r.error?.message).not.toMatch(/could not be sent/);
  },
);

test(
  "a PUT redirected to a real server whose certificate fails verification fails CONNECTION_NOT_SECURE before reaching it",
  async () => {
    const { server, reached } = await untrusted();
    let first = 0;
    const r = await listening(server, "https", (secure) =>
      withServer(
        (_request, response) => {
          first += 1;
          response.writeHead(307, { location: `${secure}/moved` }).end();
        },
        (origin) => sendTo.run(["send", "PUT", `${origin}/me/feed`, ...tlsDeadline]),
      ),
    );
    expect(first).toBe(1);
    expect(reached()).toBe(0);
    expect(r.error).toMatchObject({ code: "CONNECTION_NOT_SECURE", hint: NOT_SECURE_HINT });
  },
  REAL_TLS_TEST_MS,
);

test.each([
  ["POST", "UNANSWERED"],
  ["PATCH", "UNANSWERED"],
  ["GET", "UNAVAILABLE"],
  ["PUT", "UNAVAILABLE"],
])(
  "an OpenSSL failure, which may come before or after the request is written, makes a %s fail %s",
  async (method, code) => {
    const r = await cli.run(["send", method, "/me/feed"], {
      fetch: failingWith("ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC"),
    });
    expect(r.error?.code).toBe(code);
  },
);

test("a POST to a server that does not speak TLS fails UNANSWERED, as any OpenSSL failure does", async () => {
  const plain = createServer((_request, response) => response.end("{}"));
  const r = await listening(plain, "https", (origin) =>
    sendTo.run(["send", "POST", `${origin}/me/feed`]),
  );
  expect(r.error?.code).toBe("UNANSWERED");
});

test.each(["POST", "GET"])(
  "a certificate that fails verification, which can only fail the handshake, makes a %s fail CONNECTION_NOT_SECURE",
  async (method) => {
    const r = await cli.run(["send", method, "/me/feed"], {
      fetch: failingWith("CERT_HAS_EXPIRED"),
    });
    expect(r.error).toMatchObject({ code: "CONNECTION_NOT_SECURE", hint: NOT_SECURE_HINT });
  },
);

const AGENTCLI_VERSION = z
  .object({ version: z.string() })
  .parse(JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"))).version;

const withHeaders = defineCommand({
  description: "Send a GET with the given headers and return the User-Agent the server saw.",
  input: z.object({
    url: z.string().describe("Where to send it"),
    userAgent: z.string().optional().describe("A User-Agent to set"),
  }),
  positionals: ["url"],
  examples: [{ input: { url: "http://localhost/" } }],
  async run({ url, userAgent }, ctx) {
    const response = await ctx.fetch(
      url,
      userAgent === undefined ? {} : { headers: { "User-Agent": userAgent } },
    );
    return { seen: await response.text() };
  },
});

const echoingUserAgent: Handler = (request, response) => {
  response.end(request.headers["user-agent"] ?? "");
};

const agentCli = createCli({ name: "todo", version: "2.3.0", commands: { get: withHeaders } });

test("ctx.fetch names the CLI and agentcli in the User-Agent it sends", async () => {
  const r = await withServer(echoingUserAgent, (origin) => agentCli.run(["get", `${origin}/`]));
  expect(r.data).toEqual({ seen: `todo/2.3.0 agentcli/${AGENTCLI_VERSION}` });
});

test("a User-Agent the command sets wins over the one ctx.fetch names", async () => {
  const r = await withServer(echoingUserAgent, (origin) =>
    agentCli.run(["get", `${origin}/`, "--user-agent", "custom/1"]),
  );
  expect(r.data).toEqual({ seen: "custom/1" });
});

test.each(["my tool", "工具"])(
  "a CLI named %j, not an RFC 9110 token, sends the request with agentcli alone in its User-Agent",
  async (name) => {
    const named = createCli({ name, version: "2.3.0", commands: { get: withHeaders } });
    const r = await withServer(echoingUserAgent, (origin) => named.run(["get", `${origin}/`]));
    expect(r.data).toEqual({ seen: `agentcli/${AGENTCLI_VERSION}` });
  },
);

test("a CLI version that is not an RFC 9110 token leaves the CLI out of the User-Agent", async () => {
  const spaced = createCli({ name: "todo", version: "2.3.0 beta", commands: { get: withHeaders } });
  const r = await withServer(echoingUserAgent, (origin) => spaced.run(["get", `${origin}/`]));
  expect(r.data).toEqual({ seen: `agentcli/${AGENTCLI_VERSION}` });
});

const withToken = defineCommand({
  description: "Send a GET with a bearer token.",
  input: z.object({ url: z.string().describe("Where to send it") }),
  positionals: ["url"],
  examples: [{ input: { url: "http://localhost/" } }],
  async run({ url }, ctx) {
    await ctx.fetch(url, { headers: { Authorization: `Bearer ${SECRET}\nX-Injected: 1` } });
    return {};
  },
});

test("a header value fetch cannot send fails without printing it", async () => {
  const tokenCli = createCli({ name: "api", version: "1.0.0", commands: { get: withToken } });
  const r = await tokenCli.run(["get", `${URL_BASE}/me`]);
  expect(r.exitCode).toBe(1);
  expect(r.error?.message).toBe(`GET ${URL_BASE}/me could not be sent.`);
  expect(leaks(r)).toBe(false);
});
