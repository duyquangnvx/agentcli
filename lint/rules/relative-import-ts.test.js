import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import rule from "./relative-import-ts.js";

RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

ruleTester.run("relative-import-ts", rule, {
  valid: [
    'import { a } from "./a.ts";',
    'import type { A } from "../types.ts";',
    'export { a } from "./a.ts";',
    'export * from "./a.ts";',
    'const a = await import("./a.ts");',
    'import { z } from "zod";',
    'import { readFile } from "node:fs/promises";',
    "const a = await import(name);",
    'import pkg from "../package.json" with { type: "json" };',
    'const pkg = await import("../package.json", { with: { type: "json" } });',
  ],
  invalid: [
    { code: 'import { a } from "./a.js";', errors: [{ messageId: "extension" }] },
    { code: 'import { a } from "../a";', errors: [{ messageId: "extension" }] },
    { code: 'export { a } from "./a.js";', errors: [{ messageId: "extension" }] },
    { code: 'export * from "./a";', errors: [{ messageId: "extension" }] },
    { code: 'const a = await import("./a.js");', errors: [{ messageId: "extension" }] },
    { code: 'import pkg from "./package.json";', errors: [{ messageId: "extension" }] },
    { code: 'const pkg = await import("./package.json");', errors: [{ messageId: "extension" }] },
    {
      code: 'import pkg from "./package.json" with { type: "text" };',
      errors: [{ messageId: "extension" }],
    },
  ],
});
