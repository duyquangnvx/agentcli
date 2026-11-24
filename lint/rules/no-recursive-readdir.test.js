import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import rule from "./no-recursive-readdir.js";

RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

ruleTester.run("no-recursive-readdir", rule, {
  valid: [
    "await readdir(dir, { withFileTypes: true });",
    "readdirSync(dir);",
    "await fs.readdir(dir, options);",
  ],
  invalid: [
    {
      code: "await readdir(dir, { recursive: true, withFileTypes: true });",
      errors: [{ messageId: "recursive" }],
    },
    { code: "fs.readdirSync(dir, { recursive: false });", errors: [{ messageId: "recursive" }] },
  ],
});
