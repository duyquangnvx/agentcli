import * as fc from "fast-check";
import { expect, test } from "vitest";

import { serverOf } from "../../src/auth/server.ts";

const RUNS = 1000;
const MAX_FOLDER = 100;

const origin = fc.constantFrom(
  "https://id.example.com",
  "https://ID.example.com",
  "https://id.example.com:8443",
  "http://127.0.0.1:8080",
  "https://[::1]",
);

const path = fc.oneof(
  fc.constant(""),
  fc.constant("/"),
  fc
    .array(fc.string({ maxLength: 8 }), { minLength: 1, maxLength: 4 })
    .map((segments) => `/${segments.map(encodeURIComponent).join("/")}`),
);

const serverUrl = fc.tuple(origin, path).map(([at, rest]) => `${at}${rest}`);

test("two Servers, origins or issuers with a path, never share a store folder, even on a file system that ignores case", () => {
  fc.assert(
    fc.property(serverUrl, serverUrl, (a, b) => {
      const first = serverOf("a", { server: a, issuer: a });
      const second = serverOf("b", { server: b, issuer: b });
      if (first.url === second.url) {
        expect(first.folder).toBe(second.folder);
        return;
      }
      expect(first.folder.toLowerCase()).not.toBe(second.folder.toLowerCase());
    }),
    { numRuns: RUNS },
  );
});

test("a Server's store folder is one name of at most 100 characters, never . or ..", () => {
  fc.assert(
    fc.property(serverUrl, (url) => {
      const { folder } = serverOf("server", { server: url, issuer: url });
      expect(folder.length).toBeLessThanOrEqual(MAX_FOLDER);
      expect(folder).not.toMatch(/[/\\:*?"<>|]/);
      expect([".", ".."]).not.toContain(folder);
    }),
    { numRuns: RUNS },
  );
});
