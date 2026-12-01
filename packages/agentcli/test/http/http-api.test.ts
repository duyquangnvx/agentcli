import { expect, test } from "vitest";
import { z } from "zod";

import { cliOn, fakeApi } from "./api.ts";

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
