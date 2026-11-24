import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import rule from "./no-path-in-regexp.js";

RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

ruleTester.run("no-path-in-regexp", rule, {
  valid: [
    "new RegExp('^a+$');",
    "new RegExp(`^${escapeRegExp(name)}$`);",
    "new RegExp(`^${escapeRegExp(name)}${UUID}$`);",
    "expect(stdout.endsWith(`Docs: ${dir}`)).toBe(true);",
  ],
  invalid: [
    { code: "new RegExp(`^Docs: ${dir}$`);", errors: [{ messageId: "spliced" }] },
    {
      code: "RegExp(`${escapeRegExp(a)}/${b}`);",
      errors: [{ messageId: "spliced" }],
    },
  ],
});
