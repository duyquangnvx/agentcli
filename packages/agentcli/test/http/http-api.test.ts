import { expect, expectTypeOf, test } from "vitest";
import { z } from "zod";

import { HTTP_ERRORS } from "../../src/http/index.ts";
import { createCli, defineCommand, type ErrorCodes } from "../../src/index.ts";
import { type Handler, withServer } from "../local-server.ts";
import { apiOn, cliOn, fakeApi } from "./api.ts";

const OK = 200;
const CREATED = 201;

test("a GET sends the API's headers and the credentials' headers, and returns the body parsed by output", async () => {
  const api = fakeApi();
  api.answer({ status: OK, body: JSON.stringify({ login: "ada", extra: 1 }) });
  const cli = cliOn(
    {
      headers: { accept: "application/json" },
      credentials: { headers: async () => ({ "x-api-key": "k1" }) },
    },
    { output: z.object({ login: z.string() }) },
  );

  const r = await cli.run(["get", "/user"], { fetch: api.fetch });

  expect([r.exitCode, r.data]).toEqual([0, { login: "ada" }]);
  const [sent] = api.sent;
  expect([sent?.method, sent?.url]).toEqual(["GET", "https://api.example.com/user"]);
  expect([sent?.headers.get("accept"), sent?.headers.get("x-api-key")]).toEqual([
    "application/json",
    "k1",
  ]);
});

test("a body that does not match output fails INVALID, exit 1, naming where in the body, with the 2xx status in details", async () => {
  const api = fakeApi();
  api.answer({ status: OK, body: JSON.stringify({ user: { login: 7 } }) });
  const cli = cliOn({}, { output: z.object({ user: z.object({ login: z.string() }) }) });

  const r = await cli.run(["get", "/me"], { fetch: api.fetch });

  expect([r.exitCode, r.error?.code, r.error?.message, r.error?.details]).toEqual([
    1,
    "INVALID",
    "Acme answered GET /me with 200 and JSON that does not match the command's output at user.login; expected JSON matching it.",
    { status: 200 },
  ]);
});

test("a body that is not JSON fails INVALID with the 2xx status in details, and an empty body is null", async () => {
  const api = fakeApi();
  api.answer({ status: CREATED, body: "<html>" }, { status: OK, body: "" });
  const cli = cliOn();

  const html = await cli.run(["get", "/me"], { fetch: api.fetch });
  const empty = await cli.run(["get", "/me"], { fetch: api.fetch });

  expect([html.exitCode, html.error?.code, html.error?.message, html.error?.details]).toEqual([
    1,
    "INVALID",
    "Acme answered GET /me with 201 and a body that is not JSON; expected JSON matching the command's output.",
    { status: 201 },
  ]);
  expect([empty.exitCode, empty.data]).toEqual([0, null]);
});

test.each([
  [401, 5, "UNAUTHORIZED"],
  [403, 5, "FORBIDDEN"],
  [404, 3, "NOT_FOUND"],
  [400, 2, "REJECTED"],
  [422, 2, "REJECTED"],
  [409, 1, "CONFLICT"],
  [418, 1, "INVALID"],
])(
  "a %i fails with exit %i and %s, naming the request, with the status in details.status",
  async (status, exitCode, code) => {
    const api = fakeApi();
    api.answer({ status, body: JSON.stringify({ message: "no" }) });
    const cli = cliOn();

    const r = await cli.run(["get", "/repos/x"], { fetch: api.fetch });

    expect([r.exitCode, r.error?.code, r.error?.details]).toEqual([exitCode, code, { status }]);
    expect(r.error?.message).toContain(`GET /repos/x with ${status}`);
  },
);

test.each([500, 429])(
  "a %i fails UNAVAILABLE from ctx.fetch, before the API Client",
  async (status) => {
    const api = fakeApi();
    api.answer({ status }, { status }, { status });
    const cli = cliOn();

    const r = await cli.run(["get", "/repos/x"], { fetch: api.fetch });

    expect([r.exitCode, r.error?.code]).toEqual([4, "UNAVAILABLE"]);
  },
);

test("a 401 fails with the error credentials.rejected makes, given the headers that were refused", async () => {
  const api = fakeApi();
  api.answer({ status: 401 });
  const refused: Readonly<Record<string, string>>[] = [];
  const cli = cliOn((fail) => ({
    credentials: {
      headers: async () => ({ authorization: "Bearer t1" }),
      rejected: async (sent) => {
        refused.push(sent);
        return fail("TOKEN_REJECTED", "The token was refused.");
      },
    },
  }));

  const r = await cli.run(["get", "/user"], { fetch: api.fetch });

  expect([r.exitCode, r.error?.code]).toEqual([4, "TOKEN_REJECTED"]);
  expect(refused).toEqual([{ authorization: "Bearer t1" }]);
});

test("a 401 goes to credentials.rejected before refine, so the credentials learn of every refusal", async () => {
  const api = fakeApi();
  api.answer({ status: 401, body: JSON.stringify({ code: "EXPIRED" }) });
  const refined: number[] = [];
  const cli = cliOn((fail) => ({
    credentials: {
      headers: async () => ({}),
      rejected: async () => fail("TOKEN_REJECTED", "The token was refused."),
    },
    refine: async (response) => {
      refined.push(response.status);
      return fail("QUOTA_SPENT", "refined");
    },
  }));

  const r = await cli.run(["get", "/user"], { fetch: api.fetch });

  expect([r.error?.code, refined]).toEqual(["TOKEN_REJECTED", []]);
});

test("without credentials.rejected, a 401 reaches refine, whose error replaces UNAUTHORIZED", async () => {
  const api = fakeApi();
  api.answer({ status: 401, body: JSON.stringify({ code: "QUOTA_SPENT" }) });
  const cli = cliOn((fail) => ({
    credentials: { headers: async () => ({ "x-api-key": "k1" }) },
    refine: async () => fail("QUOTA_SPENT", "Acme's quota is spent."),
  }));

  const r = await cli.run(["get", "/user"], { fetch: api.fetch });

  expect(r.error?.code).toBe("QUOTA_SPENT");
});

test("refine's and credentials.rejected's errors are thrown as they made them, with no status added", async () => {
  const api = fakeApi();
  api.answer({ status: 401 }, { status: 403 });
  const cli = cliOn((fail) => ({
    credentials: {
      headers: async () => ({}),
      rejected: async () => fail("TOKEN_REJECTED", "The token was refused."),
    },
    refine: async () => fail("QUOTA_SPENT", "Acme's quota is spent."),
  }));

  const rejected = await cli.run(["get", "/user"], { fetch: api.fetch });
  const refined = await cli.run(["get", "/user"], { fetch: api.fetch });

  expect([rejected.error?.code, rejected.error?.details]).toEqual(["TOKEN_REJECTED", undefined]);
  expect([refined.error?.code, refined.error?.details]).toEqual(["QUOTA_SPENT", undefined]);
});

test("an array query value repeats its key, a number or boolean is sent as JSON writes it, and undefined is left out", async () => {
  const api = fakeApi();
  const cli = cliOn(
    {},
    { query: { tag: ["a", 2, true], page: 2, draft: false, skip: undefined, q: "a b&c" } },
  );

  const r = await cli.run(["get", "/issues?state=open"], { fetch: api.fetch });

  expect(r.exitCode).toBe(0);
  expect(api.sent.map(({ url }) => url)).toEqual([
    "https://api.example.com/issues?state=open&tag=a&tag=2&tag=true&page=2&draft=false&q=a+b%26c",
  ]);
});

test("refine's error is thrown in place of the status table's, and undefined leaves the table to decide", async () => {
  const api = fakeApi();
  api.answer(
    { status: 403, body: JSON.stringify({ code: "QUOTA_SPENT" }) },
    { status: 403, body: JSON.stringify({ code: "NO_ACCESS" }) },
  );
  const cli = cliOn((fail) => ({
    refine: async (_response, body) =>
      z.object({ code: z.literal("QUOTA_SPENT") }).safeParse(body).success
        ? fail("QUOTA_SPENT", "Acme's quota is spent.")
        : undefined,
  }));

  const spent = await cli.run(["get", "/user"], { fetch: api.fetch });
  const forbidden = await cli.run(["get", "/user"], { fetch: api.fetch });

  expect([spent.error?.code, spent.error?.message, forbidden.error?.code]).toEqual([
    "QUOTA_SPENT",
    "Acme's quota is spent.",
    "FORBIDDEN",
  ]);
});

test("refine gets the response and its body parsed as JSON, or undefined when the body is empty or not JSON", async () => {
  const api = fakeApi();
  api.answer(
    { status: 404, headers: { "x-id": "a" }, body: JSON.stringify({ code: 7 }) },
    { status: 404, body: "" },
    { status: 404, body: "<html>" },
  );
  const seen: unknown[] = [];
  const cli = cliOn({
    refine: async (response, body) => {
      seen.push([response.status, response.headers.get("x-id"), body]);
      return undefined;
    },
  });

  const json = await cli.run(["get", "/x"], { fetch: api.fetch });
  const empty = await cli.run(["get", "/x"], { fetch: api.fetch });
  const html = await cli.run(["get", "/x"], { fetch: api.fetch });

  expect(seen).toEqual([
    [404, "a", { code: 7 }],
    [404, null, undefined],
    [404, null, undefined],
  ]);
  expect([json.error?.code, empty.error?.code, html.error?.code]).toEqual([
    "NOT_FOUND",
    "NOT_FOUND",
    "NOT_FOUND",
  ]);
});

test("refine runs only on a status outside 2xx, so a 2xx body reaches output untouched", async () => {
  const api = fakeApi();
  api.answer({ status: OK, body: JSON.stringify({ code: "QUOTA_SPENT" }) });
  const cli = cliOn((fail) => ({ refine: async () => fail("QUOTA_SPENT", "refined") }));

  const r = await cli.run(["get", "/x"], { fetch: api.fetch });

  expect([r.exitCode, r.data]).toEqual([0, { code: "QUOTA_SPENT" }]);
});

test("a POST with a body sends it as JSON with content-type: application/json, keeping the API's headers", async () => {
  const api = fakeApi();
  const cli = cliOn(
    { headers: { accept: "application/json" } },
    { method: "POST", body: { title: "x", labels: ["bug"], draft: false } },
  );

  const r = await cli.run(["get", "/issues"], { fetch: api.fetch });

  expect(r.exitCode).toBe(0);
  const [sent] = api.sent;
  expect([sent?.method, sent?.text, sent?.headers.get("content-type")]).toEqual([
    "POST",
    '{"title":"x","labels":["bug"],"draft":false}',
    "application/json",
  ]);
  expect(sent?.headers.get("accept")).toBe("application/json");
});

test("a body is sent as application/json whatever case the API's headers name Content-Type in", async () => {
  const api = fakeApi();
  const cli = cliOn(
    { headers: { "Content-Type": "text/plain" } },
    { method: "POST", body: { title: "x" } },
  );

  await cli.run(["get", "/issues"], { fetch: api.fetch });

  expect(api.sent[0]?.headers.get("content-type")).toBe("application/json");
});

test("a body's content-type replaces one the credentials' headers give", async () => {
  const api = fakeApi();
  const cli = cliOn(
    { credentials: { headers: async () => ({ "content-type": "text/plain", "x-api-key": "k1" }) } },
    { method: "POST", body: { title: "x" } },
  );

  await cli.run(["get", "/issues"], { fetch: api.fetch });

  expect([api.sent[0]?.headers.get("content-type"), api.sent[0]?.headers.get("x-api-key")]).toEqual(
    ["application/json", "k1"],
  );
});

const BAD_GATEWAY = 502;

test.each([
  { method: "POST", idempotent: undefined, exitCode: 1, code: "UNANSWERED" },
  { method: "POST", idempotent: true, exitCode: 4, code: "UNAVAILABLE" },
  { method: "PATCH", idempotent: undefined, exitCode: 1, code: "UNANSWERED" },
  { method: "PUT", idempotent: undefined, exitCode: 4, code: "UNAVAILABLE" },
  { method: "PUT", idempotent: false, exitCode: 1, code: "UNANSWERED" },
  { method: "DELETE", idempotent: undefined, exitCode: 4, code: "UNAVAILABLE" },
] as const)(
  "a $method with idempotent $idempotent whose answer is lost to a 502 fails exit $exitCode, $code",
  async ({ method, idempotent, exitCode, code }) => {
    const api = fakeApi();
    api.answer({ status: BAD_GATEWAY }, { status: BAD_GATEWAY }, { status: BAD_GATEWAY });
    const cli = cliOn({}, { method, ...(idempotent === undefined ? {} : { idempotent }) });

    const r = await cli.run(["get", "/issues"], { fetch: api.fetch });

    expect([r.exitCode, r.error?.code]).toEqual([exitCode, code]);
  },
);

test("a DELETE without a body sends no body and no content-type", async () => {
  const api = fakeApi();
  const cli = cliOn({}, { method: "DELETE" });

  const r = await cli.run(["get", "/issues/7"], { fetch: api.fetch });

  expect(r.exitCode).toBe(0);
  const [sent] = api.sent;
  expect([sent?.method, sent?.text, sent?.headers.get("content-type")]).toEqual([
    "DELETE",
    undefined,
    null,
  ]);
});

test("a write's failure names its method, and a 204's empty body is null", async () => {
  const api = fakeApi();
  api.answer({ status: 422 }, { status: 204 });
  const cli = cliOn({}, { method: "PATCH", body: { state: "closed" } });

  const rejected = await cli.run(["get", "/issues/7"], { fetch: api.fetch });
  const done = await cli.run(["get", "/issues/7"], { fetch: api.fetch });

  expect([rejected.exitCode, rejected.error?.message]).toEqual([
    2,
    "Acme answered PATCH /issues/7 with 422.",
  ]);
  expect([done.exitCode, done.data]).toEqual([0, null]);
});

test("withHeaders: true returns the parsed body as data beside the answer's headers, and without it the data alone", async () => {
  const api = fakeApi();
  const Items = z.array(z.number());
  api.answer(
    {
      status: OK,
      headers: { link: '<https://api.example.com/items?page=2>; rel="next"' },
      body: "[1,2]",
    },
    { status: OK, body: "[3]" },
  );
  const acme = apiOn();
  const pages = defineCommand({
    description: "GET /items twice, with and without its headers.",
    input: z.object({}),
    output: z.object({ first: Items, link: z.string().nullable(), second: Items }),
    uses: { acme },
    async run(_input, ctx) {
      const { data, headers } = await ctx.acme.request({
        path: "/items",
        output: Items,
        withHeaders: true,
      });
      expectTypeOf(data).toEqualTypeOf<number[]>();
      expectTypeOf(headers).toEqualTypeOf<Headers>();
      const second = await ctx.acme.request({ path: "/items", output: Items });
      expectTypeOf(second).toEqualTypeOf<number[]>();
      return { first: data, link: headers.get("link"), second };
    },
  });
  const cli = createCli({ name: "acme", version: "1.0.0", commands: { pages } });

  const r = await cli.run(["pages"], { fetch: api.fetch });

  expect([r.exitCode, r.data]).toEqual([
    0,
    { first: [1, 2], link: '<https://api.example.com/items?page=2>; rel="next"', second: [3] },
  ]);
});

test("a 3xx to another host fails INVALID naming the status and Location, and the other host receives nothing", async () => {
  const reached: string[] = [];
  const r = await withServer(
    (request, response) => {
      reached.push(request.url ?? "");
      response.end("{}");
    },
    (elsewhere) =>
      withServer(
        (_request, response) => {
          response.writeHead(302, { location: `${elsewhere}/user` });
          response.end();
        },
        async (origin) => ({
          ...(await cliOn({
            baseUrl: origin,
            headers: { "x-static": "s1" },
            credentials: { headers: async () => ({ "x-api-key": "k1" }) },
          }).run(["get", "/user"])),
          origin,
          elsewhere,
        }),
      ),
  );

  expect([r.exitCode, r.error?.code, r.error?.message, r.error?.details]).toEqual([
    1,
    "INVALID",
    `Acme answered GET /user with 302 to ${r.elsewhere}/user; expected a 2xx status, as the client follows a redirect only to a path under ${r.origin}.`,
    { location: `${r.elsewhere}/user`, status: 302 },
  ]);
  expect(reached).toEqual([]);
});

test("a 301 to a path under the API's base is followed with the same request, as for a renamed repository", async () => {
  const sent: string[] = [];
  const r = await withServer(
    (request, response) => {
      sent.push(`${request.method} ${request.url} ${String(request.headers["x-api-key"])}`);
      if (request.url === "/api/repos/old") {
        response.writeHead(301, { location: "/api/repositories/7?page=1" });
        response.end();
        return;
      }
      response.end(JSON.stringify({ name: "new" }));
    },
    (origin) =>
      cliOn({
        baseUrl: `${origin}/api`,
        credentials: { headers: async () => ({ "x-api-key": "k1" }) },
      }).run(["get", "/repos/old"]),
  );

  expect([r.exitCode, r.data]).toEqual([0, { name: "new" }]);
  expect(sent).toEqual(["GET /api/repos/old k1", "GET /api/repositories/7?page=1 k1"]);
});

test("a POST's 307 is not followed, so it fails INVALID, and a POST marked idempotent is", async () => {
  const sent: string[] = [];
  const handle: Handler = (request, response) => {
    sent.push(`${request.method} ${request.url}`);
    if (request.url === "/posts") {
      response.writeHead(307, { location: "/v2/posts" });
      response.end();
      return;
    }
    response.end("{}");
  };
  const post = { method: "POST", body: {} } as const;

  const plain = await withServer(handle, (origin) =>
    cliOn({ baseUrl: origin }, post).run(["get", "/posts"]),
  );
  const marked = await withServer(handle, (origin) =>
    cliOn({ baseUrl: origin }, { ...post, idempotent: true }).run(["get", "/posts"]),
  );

  expect([plain.exitCode, plain.error?.code, plain.error?.message, plain.error?.details]).toEqual([
    1,
    "INVALID",
    "Acme answered POST /posts with 307 to /v2/posts; expected a 2xx status, as the client follows a redirect only for an idempotent request.",
    { location: "/v2/posts", status: 307 },
  ]);
  expect([marked.exitCode, marked.data]).toEqual([0, {}]);
  expect(sent).toEqual(["POST /posts", "POST /posts", "POST /v2/posts"]);
});

test.each([
  ["PUT", 303, {}],
  ["POST", 302, { idempotent: true }],
  ["POST", 301, { idempotent: true }],
] as const)(
  "a %s's %i is followed as a GET with no body and no content-type, as the Fetch standard's HTTP-redirect fetch does",
  async (method, status, marked) => {
    const sent: string[] = [];
    const r = await withServer(
      (request, response) => {
        let text = "";
        request.on("data", (chunk: Buffer) => {
          text += chunk.toString();
        });
        request.on("end", () => {
          sent.push(
            `${request.method} ${request.url} ${String(request.headers["content-type"])} ${text}`,
          );
          if (request.url === "/jobs") {
            response.writeHead(status, { location: "/jobs/7" });
            response.end();
            return;
          }
          response.end(JSON.stringify({ id: 7 }));
        });
      },
      (origin) =>
        cliOn({ baseUrl: origin }, { method, body: { name: "x" }, ...marked }).run([
          "get",
          "/jobs",
        ]),
    );

    expect([r.exitCode, r.data]).toEqual([0, { id: 7 }]);
    expect(sent).toEqual([
      `${method} /jobs application/json {"name":"x"}`,
      "GET /jobs/7 undefined ",
    ]);
  },
);

test("a redirect to the API's origin but out of its base path is not followed", async () => {
  const sent: string[] = [];
  const r = await withServer(
    (request, response) => {
      sent.push(request.url ?? "");
      response.writeHead(302, { location: "/other/user" });
      response.end();
    },
    async (origin) => ({
      ...(await cliOn({ baseUrl: `${origin}/api` }).run(["get", "/user"])),
      origin,
    }),
  );

  expect([r.exitCode, r.error?.code, r.error?.message, r.error?.details]).toEqual([
    1,
    "INVALID",
    `Acme answered GET /user with 302 to /other/user; expected a 2xx status, as the client follows a redirect only to a path under ${r.origin}/api.`,
    { location: "/other/user", status: 302 },
  ]);
  expect(sent).toEqual(["/api/user"]);
});

test("a redirect chain that stops fails INVALID with the last hop's status and Location", async () => {
  const sent: string[] = [];
  const r = await withServer(
    (request, response) => {
      sent.push(request.url ?? "");
      if (request.url === "/api/user") {
        response.writeHead(301, { location: "/api/v2/user" });
      } else {
        response.writeHead(307, { location: "/other/user" });
      }
      response.end();
    },
    (origin) => cliOn({ baseUrl: `${origin}/api` }).run(["get", "/user"]),
  );

  expect([r.exitCode, r.error?.code, r.error?.details]).toEqual([
    1,
    "INVALID",
    { location: "/other/user", status: 307 },
  ]);
  expect(sent).toEqual(["/api/user", "/api/v2/user"]);
});

test("a sixth redirect in a row fails INVALID after five are followed", async () => {
  const sent: string[] = [];
  const r = await withServer(
    (request, response) => {
      sent.push(request.url ?? "");
      response.writeHead(302, { location: `/hop/${sent.length}` });
      response.end();
    },
    (origin) => cliOn({ baseUrl: origin }).run(["get", "/hop/0"]),
  );

  expect([r.exitCode, r.error?.code, r.error?.message, r.error?.details]).toEqual([
    1,
    "INVALID",
    "Acme answered GET /hop/0 with 302 to /hop/6; expected a 2xx status, as the client follows at most 5 redirects.",
    { location: "/hop/6", status: 302 },
  ]);
  expect(sent).toEqual(["/hop/0", "/hop/1", "/hop/2", "/hop/3", "/hop/4", "/hop/5"]);
});

test("a 3xx without a Location fails INVALID with only its status in details", async () => {
  const api = fakeApi();
  api.answer({ status: 300 });
  const cli = cliOn();

  const r = await cli.run(["get", "/user"], { fetch: api.fetch });

  expect([r.exitCode, r.error?.code, r.error?.message, r.error?.details]).toEqual([
    1,
    "INVALID",
    "Acme answered GET /user with 300; expected a 2xx status.",
    { status: 300 },
  ]);
});

test("HTTP_ERRORS is a table of Error Codes a Resource can declare", () => {
  expectTypeOf(HTTP_ERRORS).toExtend<ErrorCodes>();
});
