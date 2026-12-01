import { expect, test } from "vitest";

import { pathOn } from "../../src/http/index.ts";
import { cliOn, fakeApi } from "./api.ts";

const PREFIXED = "https://api.example.com/api/v1";
const ESCAPES = ["/../x", "/%2e%2e/x", "/./../x", "/..", "/..%2Fx/../../y"] as const;
const OFF_ORIGIN = ["//evil.example/x", "/\\evil.example/x", "/\t/evil.example/x", "//["] as const;

test.each([PREFIXED, `${PREFIXED}/`])(
  "a path is sent under the base URL's path %s",
  async (baseUrl) => {
    const api = fakeApi();
    const r = await cliOn({ baseUrl }).run(["get", "/games/7"], { fetch: api.fetch });

    expect(r.exitCode).toBe(0);
    expect(api.sent.map(({ url }) => url)).toEqual(["https://api.example.com/api/v1/games/7"]);
  },
);

test.each(ESCAPES)(
  "a path %j that leaves the base path fails OFF_ORIGIN, exit 2, and sends nothing",
  async (path) => {
    const api = fakeApi();
    const r = await cliOn({ baseUrl: PREFIXED }).run(["get", path], { fetch: api.fetch });

    expect([r.exitCode, r.error?.code]).toEqual([2, "OFF_ORIGIN"]);
    expect(api.sent).toEqual([]);
  },
);

test.each(OFF_ORIGIN)(
  "a path %j that leaves the origin fails OFF_ORIGIN, exit 2, and sends nothing",
  async (path) => {
    const api = fakeApi();
    const r = await cliOn().run(["get", path], { fetch: api.fetch });

    expect([r.exitCode, r.error?.code, r.error?.message]).toEqual([
      2,
      "OFF_ORIGIN",
      `${JSON.stringify(path)} is not a path on Acme's API at https://api.example.com.`,
    ]);
    expect(api.sent).toEqual([]);
  },
);

test("pathOn refuses the paths the client refuses, with what a path must be, and takes one under the base path", () => {
  const prefixed = pathOn(PREFIXED);
  const bare = pathOn("https://api.example.com");

  expect(ESCAPES.map((path) => prefixed.safeParse(path).success)).toEqual(ESCAPES.map(() => false));
  expect(OFF_ORIGIN.map((path) => bare.safeParse(path).success)).toEqual(
    OFF_ORIGIN.map(() => false),
  );
  expect(bare.safeParse("users").error?.issues.map(({ message }) => message)).toEqual([
    "must be a path on https://api.example.com, starting with a single /",
  ]);
  expect(prefixed.safeParse("/../x").error?.issues.map(({ message }) => message)).toEqual([
    "must be a path on https://api.example.com/api/v1, starting with a single /",
  ]);
  expect(prefixed.parse("/games/7")).toBe("/games/7");
});
