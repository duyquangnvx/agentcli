import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";

import rule from "./no-comments.js";

RuleTester.describe = describe;
RuleTester.it = it;

const allowlist = join(mkdtempSync(join(tmpdir(), "no-comments-")), "allowed-comments.json");
writeFileSync(
  allowlist,
  JSON.stringify([
    { file: "/repo/src/clock.ts", comment: "Safari fires focus twice.", reason: "Browser quirk." },
  ]),
);
const options = [{ allowlist }];

const ruleTester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });

ruleTester.run("no-comments", rule, {
  valid: [
    { code: "/** Parses a duration. */\nexport function parse(): void {}", options },
    { code: "// oxlint-disable-next-line no-console -- CLI output\nconsole.log(1);", options },
    { code: "// @ts-expect-error -- the type is wrong upstream\nconst n: number = 'x';", options },
    { code: "// SPDX-License-Identifier: MIT\nexport const a = 1;", options },
    { code: "#!/usr/bin/env node\nexport const a = 1;", options },
    {
      code: "// Safari fires focus twice.\nexport const a = 1;",
      filename: "/repo/src/clock.ts",
      options,
    },
  ],
  invalid: [
    {
      code: "// Add one to the count.\nexport const a = 1;",
      options,
      errors: [{ messageId: "comment" }],
    },
    { code: "/** Not on an export. */\nconst a = 1;", options, errors: [{ messageId: "comment" }] },
    {
      code: "// Safari fires focus twice.\nexport const a = 1;",
      filename: "/repo/src/other.ts",
      options,
      errors: [{ messageId: "comment" }],
    },
  ],
});
