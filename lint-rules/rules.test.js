import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import noJsonParse from "./no-json-parse.js";
import noPathInRegexp from "./no-path-in-regexp.js";
import noProcessEnv from "./no-process-env.js";
import noRecursiveReaddir from "./no-recursive-readdir.js";
import noUrlPathname from "./no-url-pathname.js";
import requireDisableDescription from "./require-disable-description.js";

RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

ruleTester.run("no-recursive-readdir", noRecursiveReaddir, {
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

ruleTester.run("no-path-in-regexp", noPathInRegexp, {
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

ruleTester.run("no-url-pathname", noUrlPathname, {
  valid: ["fileURLToPath(new URL('./x.ts', import.meta.url));", "new URL(String(input)).pathname;"],
  invalid: [
    {
      code: "const p = new URL('./fixtures/eval.ts', import.meta.url).pathname;",
      errors: [{ messageId: "pathname" }],
    },
  ],
});

ruleTester.run("no-json-parse", noJsonParse, {
  valid: ["const parsed = parseJson(text);", "JSON.stringify(value);"],
  invalid: [{ code: "const value = JSON.parse(text);", errors: [{ messageId: "direct" }] }],
});

ruleTester.run("no-process-env", noProcessEnv, {
  valid: ["const env = ctx.env.TOKEN;", "run(argv, { env: options.env });"],
  invalid: [
    { code: "const token = process.env.TOKEN;", errors: [{ messageId: "direct" }] },
    { code: "cli.run(argv, { env: process.env });", errors: [{ messageId: "direct" }] },
  ],
});

ruleTester.run("require-disable-description", requireDisableDescription, {
  valid: ["// oxlint-disable-next-line no-console -- prints the CLI's own output\nconsole.log(1);"],
  invalid: [
    {
      code: "// oxlint-disable-next-line no-console\nconsole.log(1);",
      errors: [{ messageId: "missing" }],
    },
  ],
});
