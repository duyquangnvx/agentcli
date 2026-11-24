import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import rule from "./no-json-parse.js";

RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

ruleTester.run("no-json-parse", rule, {
  valid: ["const parsed = parseJson(text);", "JSON.stringify(value);"],
  invalid: [{ code: "const value = JSON.parse(text);", errors: [{ messageId: "direct" }] }],
});
