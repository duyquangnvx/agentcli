import { expect, test } from "vitest";

import { bearer } from "../../src/http/index.ts";
import { cliOn, fakeApi } from "./api.ts";

const OK = 200;
const UNAUTHORIZED = 401;

test("bearer sends each call the token auth hands it, and a 401 asks auth for the error to that token", async () => {
  const api = fakeApi();
  api.answer({ status: OK }, { status: UNAUTHORIZED });
  const tokens = ["t1", "t2"];
  const refused: string[] = [];
  const cli = cliOn((fail) => ({
    credentials: bearer({
      token: async () => tokens.shift() ?? "",
      rejected: async (token) => {
        refused.push(token);
        return fail("TOKEN_REJECTED", "The token was refused.");
      },
    }),
  }));

  const first = await cli.run(["get", "/user"], { fetch: api.fetch });
  const second = await cli.run(["get", "/user"], { fetch: api.fetch });

  expect([first.exitCode, second.exitCode, second.error?.code]).toEqual([0, 4, "TOKEN_REJECTED"]);
  expect(api.sent.map(({ headers }) => headers.get("authorization"))).toEqual([
    "Bearer t1",
    "Bearer t2",
  ]);
  expect(refused).toEqual(["t2"]);
});
