import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const HOW_TO = "docs/how-to/sign-in-to-an-api.md";
const kernel = (path: string): string =>
  fileURLToPath(new URL(`../../agentcli/${path}`, import.meta.url));
const AUTH_README = fileURLToPath(new URL("../README.md", import.meta.url));

test("the how-to Sign in to an API exists, says which real provider it was checked against, and is linked from the docs index and the auth README", async () => {
  expect(existsSync(kernel(HOW_TO))).toBe(true);
  const howTo = await readFile(kernel(HOW_TO), "utf8");
  expect(howTo).toMatch(/^# Sign in to an API\n/);
  expect(howTo).toContain("**Checked against GitHub's device flow on 2026-11-22**");
  expect(await readFile(kernel("README.md"), "utf8")).toContain(`[Sign in to an API](${HOW_TO})`);
  expect(await readFile(AUTH_README, "utf8")).toContain(`packages/agentcli/${HOW_TO}`);
});
