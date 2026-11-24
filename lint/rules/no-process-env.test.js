import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import rule from "./no-process-env.js";

RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

ruleTester.run("no-process-env", rule, {
  valid: ["const env = ctx.env.TOKEN;", "run(argv, { env: options.env });"],
  invalid: [
    { code: "const token = process.env.TOKEN;", errors: [{ messageId: "direct" }] },
    { code: "cli.run(argv, { env: process.env });", errors: [{ messageId: "direct" }] },
  ],
});
