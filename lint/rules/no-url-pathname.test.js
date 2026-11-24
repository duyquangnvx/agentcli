import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import rule from "./no-url-pathname.js";

RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

ruleTester.run("no-url-pathname", rule, {
  valid: ["fileURLToPath(new URL('./x.ts', import.meta.url));", "new URL(String(input)).pathname;"],
  invalid: [
    {
      code: "const p = new URL('./fixtures/eval.ts', import.meta.url).pathname;",
      errors: [{ messageId: "pathname" }],
    },
  ],
});
