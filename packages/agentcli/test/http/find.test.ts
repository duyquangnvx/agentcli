import { expect, expectTypeOf, test } from "vitest";
import { z } from "zod";

import type { HttpApi } from "../../src/http/index.ts";
import { cliOn, fakeApi } from "./api.ts";

const OK = 200;
const NOT_FOUND = 404;
const CALLS = 2;
const ATTEMPTS_AT_MOST = 3;

test("find returns the body parsed by output for a 2xx, and undefined for a 404", async () => {
  const api = fakeApi();
  api.answer(
    { status: OK, body: JSON.stringify({ login: "ada", extra: 1 }) },
    { status: NOT_FOUND, body: JSON.stringify({ message: "Not Found" }) },
  );
  const cli = cliOn({}, { output: z.object({ login: z.string() }) });

  const found = await cli.run(["find", "/users/ada"], { fetch: api.fetch });
  const missing = await cli.run(["find", "/users/nobody"], { fetch: api.fetch });

  expect([found.exitCode, found.data]).toEqual([0, { found: true, body: { login: "ada" } }]);
  expect([missing.exitCode, missing.data]).toEqual([0, { found: false }]);
});

test("find returns undefined for a 404 that refine leaves to the table", async () => {
  const api = fakeApi();
  api.answer({ status: NOT_FOUND, body: JSON.stringify({ message: "Not Found" }) });
  const cli = cliOn({ refine: async () => undefined });

  const missing = await cli.run(["find", "/users/nobody"], { fetch: api.fetch });

  expect([missing.exitCode, missing.data]).toEqual([0, { found: false }]);
});

test.each([
  [401, 5, "UNAUTHORIZED"],
  [403, 5, "FORBIDDEN"],
  [400, 2, "REJECTED"],
  [422, 2, "REJECTED"],
  [409, 1, "CONFLICT"],
  [418, 1, "INVALID"],
  [500, 4, "UNAVAILABLE"],
])("find fails a %i with exit %i and %s, as request does", async (status, exitCode, code) => {
  const api = fakeApi();
  api.answer(...Array.from({ length: CALLS * ATTEMPTS_AT_MOST }, () => ({ status })));
  const cli = cliOn();

  const found = await cli.run(["find", "/repos/x"], { fetch: api.fetch });
  const requested = await cli.run(["get", "/repos/x"], { fetch: api.fetch });

  expect([found.exitCode, found.error?.code]).toEqual([exitCode, code]);
  expect([found.exitCode, found.error?.code, found.error?.message, found.error?.details]).toEqual([
    requested.exitCode,
    requested.error?.code,
    requested.error?.message,
    requested.error?.details,
  ]);
});

test("find fails a 404 that refine claims with refine's error, and a body output rejects INVALID", async () => {
  const api = fakeApi();
  api.answer(
    { status: NOT_FOUND, headers: { "x-quota": "0" } },
    { status: OK, body: JSON.stringify({ login: 7 }) },
  );
  const cli = cliOn(
    (fail) => ({
      refine: async (response) =>
        response.headers.get("x-quota") === "0"
          ? fail("QUOTA_SPENT", "Acme's quota is spent.")
          : undefined,
    }),
    { output: z.object({ login: z.string() }) },
  );

  const spent = await cli.run(["find", "/user"], { fetch: api.fetch });
  const invalid = await cli.run(["find", "/user"], { fetch: api.fetch });

  expect([spent.error?.code, invalid.error?.code, invalid.error?.details]).toEqual([
    "QUOTA_SPENT",
    "INVALID",
    { status: 200 },
  ]);
});

test("find refuses an output that may be undefined, since undefined is how it says absent", () => {
  expectTypeOf<HttpApi["find"]>().toBeCallableWith({ path: "/user", output: z.string() });
  expectTypeOf<HttpApi["find"]>().toBeCallableWith({
    path: "/user",
    // @ts-expect-error an optional output cannot tell a missing path from a body that is undefined
    output: z.string().optional(),
  });
});
