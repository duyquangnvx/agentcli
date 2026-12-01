import { expect, expectTypeOf, test } from "vitest";
import { z } from "zod";

import { createCli, defineCommand } from "../../src/index.ts";
import { apiOn, cliOn, fakeApi } from "./api.ts";

const OK = 200;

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

test("a body that does not match output fails INVALID, exit 1, naming where in the body", async () => {
  const api = fakeApi();
  api.answer({ status: OK, body: JSON.stringify({ user: { login: 7 } }) });
  const cli = cliOn({}, { output: z.object({ user: z.object({ login: z.string() }) }) });

  const r = await cli.run(["get", "/me"], { fetch: api.fetch });

  expect([r.exitCode, r.error?.code, r.error?.message]).toEqual([
    1,
    "INVALID",
    "Acme answered GET /me with 200 and JSON that does not match the command's output at user.login; expected JSON matching it.",
  ]);
});

test("a body that is not JSON fails INVALID, and an empty body is null", async () => {
  const api = fakeApi();
  api.answer({ status: OK, body: "<html>" }, { status: OK, body: "" });
  const cli = cliOn();

  const html = await cli.run(["get", "/me"], { fetch: api.fetch });
  const empty = await cli.run(["get", "/me"], { fetch: api.fetch });

  expect([html.exitCode, html.error?.code, html.error?.message]).toEqual([
    1,
    "INVALID",
    "Acme answered GET /me with 200 and a body that is not JSON; expected JSON matching the command's output.",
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
  [500, 4, "UNAVAILABLE"],
  [429, 4, "UNAVAILABLE"],
])("a %i fails with exit %i and %s, naming the request", async (status, exitCode, code) => {
  const api = fakeApi();
  api.answer({ status }, { status }, { status });
  const cli = cliOn();

  const r = await cli.run(["get", "/repos/x"], { fetch: api.fetch });

  expect([r.exitCode, r.error?.code]).toEqual([exitCode, code]);
  if (code !== "UNAVAILABLE") expect(r.error?.message).toContain(`GET /repos/x with ${status}`);
});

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

test("quirk's error is thrown in place of the status table's, and undefined leaves the table to decide", async () => {
  const api = fakeApi();
  api.answer({ status: 403, headers: { "x-quota": "0" } }, { status: 403 });
  const cli = cliOn((fail) => ({
    quirk: (response) =>
      response.headers.get("x-quota") === "0"
        ? fail("TOKEN_REJECTED", "Acme's quota is spent.")
        : undefined,
  }));

  const spent = await cli.run(["get", "/user"], { fetch: api.fetch });
  const forbidden = await cli.run(["get", "/user"], { fetch: api.fetch });

  expect([spent.error?.code, forbidden.error?.code]).toEqual(["TOKEN_REJECTED", "FORBIDDEN"]);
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
