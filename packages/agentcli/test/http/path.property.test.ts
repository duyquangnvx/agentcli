import * as fc from "fast-check";
import { expect, test } from "vitest";

import { pathOn } from "../../src/http/index.ts";
import { cliOn, fakeApi } from "./api.ts";

const RUNS = 300;
const BASE_URL = "https://api.example.com/api/v1";
const INSIDE = /^https:\/\/api\.example\.com\/api\/v1(\/|$|\?)/;

const pieces = fc.constantFrom(
  "/",
  "//",
  "\\",
  "\t",
  "\n",
  " ",
  "@",
  ":",
  "?",
  "#",
  "[",
  "%2F",
  "%2e",
  "%2E%2E",
  "..",
  ".",
  "api",
  "v1",
  "evil.example",
  "api.example.com",
  "https:",
  "file:",
);

const paths = fc
  .oneof(
    fc.array(pieces, { maxLength: 8 }).map((parts) => parts.join("")),
    fc.string(),
  )
  .map((path) => `/${path}` as const);

const cli = cliOn({ baseUrl: BASE_URL });
const schema = pathOn(BASE_URL);

test("a path is sent only under the base URL's origin and path, and pathOn takes exactly the paths the client sends", async () => {
  await fc.assert(
    fc.asyncProperty(paths, async (path) => {
      const api = fakeApi();
      const r = await cli.run(["get", "--path", path], { fetch: api.fetch });
      const refused = r.error?.code === "OFF_ORIGIN";
      expect(api.sent.filter(({ url }) => !INSIDE.test(url))).toEqual([]);
      expect(api.sent.length === 0).toBe(refused);
      expect(schema.safeParse(path).success).toBe(!refused);
    }),
    { numRuns: RUNS },
  );
});
