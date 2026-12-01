import { fileURLToPath } from "node:url";

import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import * as fc from "fast-check";
import { expect, test } from "vitest";
import { z } from "zod";

import { cli as ghAgent } from "../cli.ts";
import { github } from "../github.ts";
import { fakeGitHub, PERSONAL_ACCESS_TOKEN } from "./fake-github.ts";
import { NOT_PATHS, OFF_ORIGIN_PATHS } from "./off-origin.ts";

const RUNS = 200;
const OK = 200;
const API_ORIGIN = "https://api.github.com";
const REFUSED = ["OFF_ORIGIN", "INVALID_INPUT", "INVALID"];

const show = defineCommand({
  description: "GET a path as given, to hand the GitHub API client a path no schema checked.",
  input: z.object({ path: z.templateLiteral(["/", z.string()]).describe("Any path") }),
  output: z.unknown(),
  positionals: ["path"],
  uses: { github },
  run: ({ path }, ctx) => ctx.github.request({ method: "GET", path, output: z.unknown() }),
});

const unchecked = createCli({
  name: "gh-test",
  packageDir: fileURLToPath(new URL("..", import.meta.url)),
  commands: { show },
});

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
  "%5C",
  "..",
  ".",
  "evil.example",
  "api.github.com",
  "https:",
  "http:",
  "file:",
  "user",
);

const tricky = fc.oneof(
  fc.array(pieces, { maxLength: 8 }).map((parts) => parts.join("")),
  fc.webUrl({ withQueryParameters: true, withFragments: true }),
  fc.string(),
  fc.constantFrom(...OFF_ORIGIN_PATHS, ...NOT_PATHS),
);

const signedIn = { env: { GITHUB_TOKEN: PERSONAL_ACCESS_TOKEN } };

const onlyToTheApi = (sent: readonly { readonly url: string }[]): void => {
  expect(sent.filter(({ url }) => new URL(url).origin !== API_ORIGIN)).toEqual([]);
};

test("a path reaches no origin but the API's: the client refuses it or sends it there", async () => {
  await fc.assert(
    fc.asyncProperty(tricky, async (path) => {
      const fake = fakeGitHub();
      const r = await unchecked.run(["show", "--path", path], { ...signedIn, fetch: fake.fetch });
      if (r.error && REFUSED.includes(r.error.code)) expect(fake.requests).toEqual([]);
      onlyToTheApi(fake.requests);
    }),
    { numRuns: RUNS },
  );
});

test("a path given to api get reaches no origin but the API's", async () => {
  await fc.assert(
    fc.asyncProperty(tricky, async (path) => {
      const fake = fakeGitHub();
      await ghAgent.run(["api", "get", "--path", path], { ...signedIn, fetch: fake.fetch });
      onlyToTheApi(fake.requests);
    }),
    { numRuns: RUNS },
  );
});

test("a Cursor reaches no origin but the API's", async () => {
  await fc.assert(
    fc.asyncProperty(tricky, async (cursor) => {
      const fake = fakeGitHub();
      const r = await ghAgent.run(
        ["issue", "list", "--repo", "octocat/hello", "--cursor", cursor],
        { ...signedIn, fetch: fake.fetch },
      );
      if (r.error && REFUSED.includes(r.error.code)) expect(fake.requests).toEqual([]);
      onlyToTheApi(fake.requests);
    }),
    { numRuns: RUNS },
  );
});

const HEADER_UNSAFE = /[\0\r\n]/;

test("a Link header's next URL becomes a Cursor only on the API's origin", async () => {
  await fc.assert(
    fc.asyncProperty(
      tricky.filter((next) => !HEADER_UNSAFE.test(next)),
      async (next) => {
        const fake = fakeGitHub();
        fake.answerApi({ status: OK, headers: { link: `<${next}>; rel="next"` }, body: "[]" });
        const r = await ghAgent.run(["issue", "list", "--repo", "octocat/hello"], {
          ...signedIn,
          fetch: fake.fetch,
        });
        if (r.error) expect(r.error.code).toBe("INVALID");
        if (r.next?.cursor !== undefined) {
          expect(new URL(r.next.cursor).origin).toBe(API_ORIGIN);
        }
      },
    ),
    { numRuns: RUNS },
  );
});
