import * as fc from "fast-check";
import { expect, test } from "vitest";

import { accountNamed } from "../../src/auth/account.ts";
import type { Account } from "../../src/auth/index.ts";

const RUNS = 1000;

const KEYS = ["a", "b", "@a", "A", "UCa", "UCb"];
const key = fc.constantFrom(...KEYS);
const word = fc.constantFrom("", ...KEYS);
const account: fc.Arbitrary<Account> = fc.record({ key, label: word });
const signedIn = fc.uniqueArray(account, { selector: ({ key }) => key, maxLength: 5 });

const names =
  (value: string) =>
  (each: Account): boolean =>
    each.key === value || (each.label !== "" && each.label === value);

test("accountNamed never picks an Account when several match the value by key or label, and picks the one when exactly one does", () => {
  fc.assert(
    fc.property(signedIn, word, (accounts, value) => {
      const matching = accounts.filter(names(value));
      const named = accountNamed(accounts, value);
      if (matching.length === 0) expect(named).toEqual({ kind: "none" });
      else if (matching.length === 1)
        expect(named).toEqual({ kind: "found", account: matching[0] });
      else expect(named).toEqual({ kind: "ambiguous", candidates: matching });
    }),
    { numRuns: RUNS },
  );
});

test("an empty label never names an Account", () => {
  fc.assert(
    fc.property(signedIn, (accounts) => {
      expect(accountNamed(accounts, "")).toEqual({ kind: "none" });
    }),
    { numRuns: RUNS },
  );
});
