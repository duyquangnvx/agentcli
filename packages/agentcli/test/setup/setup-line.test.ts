import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import { type Cli, createCli } from "../../src/index.ts";
import { setupLineOf } from "../../src/setup/index.ts";
import { type Manifest, scratch, writePackage } from "./machine.ts";

const cliAt = async (manifest: Manifest, registry?: string): Promise<Cli> => {
  const packageDir = await scratch();
  await writePackage(packageDir, manifest);
  return createCli({
    name: "tool",
    packageFrom: packageDir,
    commands: {},
    ...(registry === undefined ? {} : { registry }),
  });
};

test("the Setup Line carries the scope's registry flag for a scoped name with a registry", async () => {
  const cli = await cliAt({
    name: "@acme/tool",
    version: "1.0.0",
    registry: "https://npm.acme.dev/",
  });
  expect(setupLineOf(cli)).toBe(
    "npx -y --@acme:registry=https://npm.acme.dev/ @acme/tool@latest setup",
  );
});

test("the Setup Line has a plain registry flag for an unscoped name, and none without a registry", async () => {
  const withRegistry = await cliAt({
    name: "tool",
    version: "1.0.0",
    registry: "https://npm.acme.dev/",
  });
  expect(setupLineOf(withRegistry)).toBe(
    "npx -y --registry=https://npm.acme.dev/ tool@latest setup",
  );

  const without = await cliAt({ name: "@acme/tool", version: "1.0.0" });
  expect(setupLineOf(without)).toBe("npx -y @acme/tool@latest setup");
});

test("the Setup Line installs from the registry createCli names over the one the package publishes to", async () => {
  const cli = await cliAt(
    {
      name: "@acme/tool",
      version: "1.0.0",
      registry: "https://git.acme.dev/api/v4/projects/7/packages/npm/",
    },
    "https://npm.acme.dev/",
  );
  expect(setupLineOf(cli)).toBe(
    "npx -y --@acme:registry=https://npm.acme.dev/ @acme/tool@latest setup",
  );
});

test("a CLI created with a version instead of a package has no Setup Line", () => {
  const cli = createCli({ name: "tool", version: "1.0.0", commands: {} });
  expect(() => setupLineOf(cli)).toThrow(/create "tool" with createCli's packageFrom option/);
});

test("a package that declares no name has no Setup Line, and the error names its package.json", async () => {
  const packageDir = await scratch();
  await writeFile(join(packageDir, "package.json"), JSON.stringify({ version: "1.0.0" }));
  const cli = createCli({ name: "tool", packageFrom: packageDir, commands: {} });
  expect(() => setupLineOf(cli)).toThrow(
    `setupLineOf installs the CLI by its package name, but ${join(packageDir, "package.json")} declares no "name".`,
  );
});
