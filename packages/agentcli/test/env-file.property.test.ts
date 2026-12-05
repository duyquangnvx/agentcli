import { isAbsolute, join } from "node:path";

import * as fc from "fast-check";
import { expect, test } from "vitest";

import { configDir } from "../src/index.ts";

const RUNS = 300;
const HOME = "/home/op";

test("configDir treats any XDG_CONFIG_HOME that is not absolute as unset", () => {
  const unset = configDir({ name: "x" }, { HOME });
  fc.assert(
    fc.property(
      fc.string().filter((value) => !isAbsolute(value)),
      (value) => {
        expect(configDir({ name: "x" }, { HOME, XDG_CONFIG_HOME: value })).toBe(unset);
      },
    ),
    { numRuns: RUNS },
  );
});

const relativePath = fc
  .array(fc.stringMatching(/^[\w.-]{1,8}$/), { minLength: 1, maxLength: 4 })
  .map((segments) => segments.join("/"));

test("configDir reads any relative HOME as the folder it names from the working folder", () => {
  fc.assert(
    fc.property(relativePath, (home) => {
      expect(configDir({ name: "x" }, { HOME: home })).toBe(
        configDir({ name: "x" }, { HOME: join(process.cwd(), home) }),
      );
    }),
    { numRuns: RUNS },
  );
});
