import { isAbsolute } from "node:path";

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
