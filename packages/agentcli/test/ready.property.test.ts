import * as fc from "fast-check";
import { expect, test } from "vitest";

import { readySocketOf } from "../src/internal/ready.ts";

const RUNS = 300;

test("an absolute path is read as itself", () => {
  fc.assert(
    fc.property(fc.string(), (rest) => {
      expect(readySocketOf(`/${rest}`)).toBe(`/${rest}`);
    }),
    { numRuns: RUNS },
  );
});

test("a relative path is refused", () => {
  fc.assert(
    fc.property(fc.string(), (rest) => {
      expect(readySocketOf(`./${rest}`)).toBeUndefined();
    }),
    { numRuns: RUNS },
  );
});
