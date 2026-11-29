import * as fc from "fast-check";
import { expect, test } from "vitest";

import { accountNamed } from "../../src/auth/account.ts";
import type { Account } from "../../src/auth/index.ts";

const RUNS = 1000;
const MAX_LABEL_MATCHES = 3;

const value = fc.string({ maxLength: 4 }).map((rest) => `v${rest}`);

const folded = (text: string): string => text.normalize("NFC").toLowerCase();
const sameIgnoringCase = (a: string, b: string): boolean => folded(a) === folded(b);

const others = (named: string): fc.Arbitrary<Account[]> =>
  fc.uniqueArray(
    fc.record({
      key: fc.string({ maxLength: 4 }).map((rest) => `o${rest}`),
      label: fc.string({ maxLength: 5 }).filter((label) => !sameIgnoringCase(label, named)),
    }),
    { selector: ({ key }) => key, maxLength: 5 },
  );

const byKeyOrBoth = (named: string): fc.Arbitrary<Account[]> =>
  fc.oneof(
    fc.constant<Account[]>([]),
    fc
      .string({ maxLength: 5 })
      .filter((label) => !sameIgnoringCase(label, named))
      .map((label): Account[] => [{ key: named, label }]),
    fc.constant<Account[]>([{ key: named, label: named }]),
  );

const byLabel = (named: string): fc.Arbitrary<Account[]> =>
  fc
    .nat({ max: MAX_LABEL_MATCHES })
    .map((count) => Array.from({ length: count }, (_, i) => ({ key: `p${i}`, label: named })));

const planted = value.chain((named) =>
  fc.tuple(others(named), byKeyOrBoth(named), byLabel(named)).chain(([rest, keyed, labelled]) =>
    fc
      .shuffledSubarray([...rest, ...keyed, ...labelled], {
        minLength: rest.length + keyed.length + labelled.length,
      })
      .map((signedIn) => ({ named, signedIn, matches: [...keyed, ...labelled] })),
  ),
);

const sortedByKey = (accounts: readonly Account[]): Account[] =>
  accounts.toSorted((a, b) => (a.key < b.key ? -1 : 1));

test("accountNamed finds the one Account planted to match by key, label or both, never picks one when several are planted, and finds none when none is", () => {
  fc.assert(
    fc.property(planted, ({ named, signedIn, matches }) => {
      const result = accountNamed(signedIn, named);
      const [only] = matches;
      if (only === undefined) expect(result).toEqual({ kind: "none" });
      else if (matches.length === 1) expect(result).toEqual({ kind: "found", account: only });
      else {
        expect(result.kind).toBe("ambiguous");
        const candidates = result.kind === "ambiguous" ? result.candidates : [];
        expect(sortedByKey(candidates)).toEqual(sortedByKey(matches));
      }
    }),
    { numRuns: RUNS },
  );
});

test("an empty value never names an Account, even one whose label is empty", () => {
  fc.assert(
    fc.property(others("v"), (signedIn) => {
      expect(accountNamed(signedIn, "")).toEqual({ kind: "none" });
    }),
    { numRuns: RUNS },
  );
});

const CASE_PAIRS: readonly (readonly [string, string])[] = [
  ["a", "A"],
  ["z", "Z"],
  ["ô", "Ô"],
  ["ì", "Ì"],
  ["đ", "Đ"],
  ["ữ", "Ữ"],
  ["@", "@"],
  ["-", "-"],
  ["1", "1"],
];

const spelledTwice = fc
  .array(fc.tuple(fc.constantFrom(...CASE_PAIRS), fc.boolean(), fc.boolean()), {
    minLength: 1,
    maxLength: 8,
  })
  .chain((letters) =>
    fc
      .tuple(
        fc.constantFrom<"NFC" | "NFD">("NFC", "NFD"),
        fc.constantFrom<"NFC" | "NFD">("NFC", "NFD"),
      )
      .map(([labelForm, valueForm]) => ({
        label: letters
          .map(([pair, upper]) => pair[upper ? 1 : 0])
          .join("")
          .normalize(labelForm),
        typed: letters
          .map(([pair, , upper]) => pair[upper ? 1 : 0])
          .join("")
          .normalize(valueForm),
      })),
  );

test("an Account is named by its label in any case and either Unicode normalization form", () => {
  fc.assert(
    fc.property(spelledTwice, ({ label, typed }) => {
      const account = { key: "UCkey", label };
      expect(accountNamed([account], typed)).toEqual({ kind: "found", account });
    }),
    { numRuns: RUNS },
  );
});
