import * as fc from "fast-check";
import { expect, test } from "vitest";

import { readyFdOf } from "../src/ready.ts";

const RUNS = 300;
const FIRST_FREE_FD = 3;
const MAX_FD = 2 ** 31 - 1;
const NON_DIGIT = fc
  .string({ minLength: 1, maxLength: 1 })
  .filter((c) => !"0123456789".includes(c));

test("every integer from 3 to the largest fd Node accepts is read as that fd", () => {
  fc.assert(
    fc.property(fc.integer({ min: FIRST_FREE_FD, max: MAX_FD }), (fd) => {
      expect(readyFdOf(String(fd))).toBe(fd);
    }),
    { numRuns: RUNS },
  );
});

test("stdin, stdout and stderr are refused", () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: FIRST_FREE_FD - 1 }), (fd) => {
      expect(readyFdOf(String(fd))).toBeUndefined();
    }),
  );
});

test("an integer past the largest fd Node accepts is refused", () => {
  fc.assert(
    fc.property(fc.bigInt({ min: BigInt(MAX_FD) + 1n, max: 10n ** 30n }), (fd) => {
      expect(readyFdOf(String(fd))).toBeUndefined();
    }),
    { numRuns: RUNS },
  );
});

test("a value holding anything but digits is refused", () => {
  fc.assert(
    fc.property(fc.string(), NON_DIGIT, fc.string(), (before, other, after) => {
      expect(readyFdOf(`${before}${other}${after}`)).toBeUndefined();
    }),
    { numRuns: RUNS },
  );
});
