import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import { setupLineOf } from "../../src/setup/index.ts";
import { scratch, writePackage } from "./machine.ts";

test("the Setup Line carries the scope's registry flag for a scoped name with a registry", async () => {
  const packageDir = await scratch();
  await writePackage(packageDir, {
    name: "@acme/tool",
    version: "1.0.0",
    registry: "https://npm.acme.dev/",
  });
  expect(setupLineOf(packageDir)).toBe(
    "npx -y --@acme:registry=https://npm.acme.dev/ @acme/tool@latest setup",
  );
});

test("the Setup Line has a plain registry flag for an unscoped name, and none without a registry", async () => {
  const withRegistry = await scratch();
  await writePackage(withRegistry, {
    name: "tool",
    version: "1.0.0",
    registry: "https://npm.acme.dev/",
  });
  expect(setupLineOf(withRegistry)).toBe(
    "npx -y --registry=https://npm.acme.dev/ tool@latest setup",
  );

  const without = await scratch();
  await writePackage(without, { name: "@acme/tool", version: "1.0.0" });
  expect(setupLineOf(without)).toBe("npx -y @acme/tool@latest setup");
});

test("a registry option replaces the registry the package publishes to", async () => {
  const packageDir = await scratch();
  await writePackage(packageDir, {
    name: "@acme/tool",
    version: "1.0.0",
    registry: "https://git.acme.dev/api/v4/projects/7/packages/npm/",
  });
  expect(setupLineOf(packageDir, { registry: "https://npm.acme.dev/" })).toBe(
    "npx -y --@acme:registry=https://npm.acme.dev/ @acme/tool@latest setup",
  );
});

test("a package.json that is not JSON has no Setup Line, and the error names the file", async () => {
  const packageDir = await scratch();
  const path = join(packageDir, "package.json");
  await writeFile(path, "{ not json");
  expect(() => setupLineOf(packageDir)).toThrow(`${path} is not JSON: `);
});
