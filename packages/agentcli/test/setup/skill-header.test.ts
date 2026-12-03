import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import { type Cli, createCli } from "../../src/index.ts";
import { skillHeaderOf } from "../../src/setup/index.ts";
import { scratch } from "./machine.ts";

interface Created {
  readonly name?: string;
  readonly registry?: string;
}

const cliWith = async (
  manifest: Readonly<Record<string, unknown>>,
  { name = "acme", registry }: Created = {},
): Promise<Cli> => {
  const packageDir = await scratch();
  for (const docs of ["docs", "share/docs"]) {
    await mkdir(join(packageDir, docs), { recursive: true });
    await writeFile(join(packageDir, docs, "README.md"), "# Guide\n");
  }
  await writeFile(join(packageDir, "CHANGELOG.md"), "# Changelog\n");
  await writeFile(
    join(packageDir, "package.json"),
    JSON.stringify({ version: "1.0.0", ...manifest }),
  );
  return createCli({
    name,
    packageFrom: packageDir,
    commands: {},
    ...(registry === undefined ? {} : { registry }),
  });
};

test("the header runs the bin's --version when the Skill loads, falling back to not installed", async () => {
  const cli = await cliWith({
    name: "acme-cli",
    bin: { acme: "./acme.js" },
    agentcli: { docs: "docs" },
  });

  const { body } = skillHeaderOf(cli);

  expect(body).toContain('!`acme --version 2>&1 || echo "acme: not installed"`');
});

test("the header lets the Skill run --version and read the docs under any node_modules install", async () => {
  const cli = await cliWith({
    name: "@acme/cli",
    bin: { acme: "./acme.js" },
    agentcli: { docs: "./share/docs/" },
  });

  const { frontmatter } = skillHeaderOf(cli);

  expect(frontmatter).toBe(
    "allowed-tools: Bash(acme --version) Read(//**/node_modules/@acme/cli/share/docs/**)",
  );
});

test("the header lets the Skill read a declared changelog under any node_modules install, and ends by telling when to read it", async () => {
  const cli = await cliWith({
    name: "@acme/cli",
    bin: { acme: "./acme.js" },
    agentcli: { docs: "docs", changelog: "./CHANGELOG.md" },
  });

  const { frontmatter, body } = skillHeaderOf(cli);

  expect(frontmatter).toBe(
    "allowed-tools: Bash(acme --version) Read(//**/node_modules/@acme/cli/docs/**) Read(//**/node_modules/@acme/cli/CHANGELOG.md)",
  );
  expect(body).toMatch(
    /When asked what is new in `acme`, or after `acme update`, read the file the `changelog` field above names\.$/,
  );
});

test("the header of a package without a changelog neither allows nor mentions one", async () => {
  const cli = await cliWith({ name: "acme", bin: "./acme.js", agentcli: { docs: "docs" } });

  const { frontmatter, body } = skillHeaderOf(cli);

  expect(frontmatter).not.toContain("CHANGELOG");
  expect(body).not.toContain("changelog");
});

test("the header names README.md as the docs file to read first, or the start file given", async () => {
  const cli = await cliWith({ name: "acme", bin: "./acme.js", agentcli: { docs: "docs" } });

  expect(skillHeaderOf(cli).body).toContain("starting with its `README.md`");
  const admin = skillHeaderOf(cli, { start: "admin.md" }).body;
  expect(admin).toContain("starting with its `admin.md`");
  expect(admin).not.toContain("README.md");
});

test("the header tells an agent that sees the line unrun to run --version itself", async () => {
  const cli = await cliWith({ name: "acme", bin: "./acme.js", agentcli: { docs: "docs" } });

  expect(skillHeaderOf(cli).body).toContain("run `acme --version` yourself");
});

test("the header tells an agent that sees upToDate false to tell the user and name update, not run it", async () => {
  const cli = await cliWith({ name: "acme", bin: "./acme.js", agentcli: { docs: "docs" } });

  expect(skillHeaderOf(cli).body).toContain(
    "If it shows `upToDate: false`, tell the user that the version in its `latest` field is out and that `acme update` installs it; do not run `acme update` yourself.",
  );
});

test("the header gives the Setup Line with the registry createCli names, or else publishConfig's", async () => {
  const manifest = {
    name: "@acme/cli",
    bin: { acme: "./acme.js" },
    agentcli: { docs: "docs" },
    publishConfig: { registry: "https://npm.acme.dev/" },
  };

  expect(skillHeaderOf(await cliWith(manifest)).body).toContain(
    "run `npx -y --@acme:registry=https://npm.acme.dev/ @acme/cli@latest setup`",
  );
  const mirrored = await cliWith(manifest, { registry: "https://mirror.acme.dev/" });
  expect(skillHeaderOf(mirrored).body).toContain(
    "run `npx -y --@acme:registry=https://mirror.acme.dev/ @acme/cli@latest setup`",
  );
});

test("the header says to ask the user to type the Setup Line when a sandbox refuses it, and which Node runs under nvm", async () => {
  const cli = await cliWith({ name: "acme", bin: "./acme.js", agentcli: { docs: "docs" } });

  const { body } = skillHeaderOf(cli);

  expect(body).toMatch(/sandbox refuses it, ask the user to type that line with `!`/);
  expect(body).toMatch(/nvm.*ask which Node their terminal runs/);
});

test("a bin given as a path is named after the package, without its scope", async () => {
  const manifest = { name: "@acme/tool", bin: "./tool.js", agentcli: { docs: "docs" } };

  expect(skillHeaderOf(await cliWith(manifest, { name: "tool" })).frontmatter).toContain(
    "Bash(tool --version)",
  );
  const misnamed = await cliWith(manifest, { name: "acme" });
  expect(() => skillHeaderOf(misnamed)).toThrow(/declares no bin "acme"; its bins are tool/);
});

test("the header of a package with several bins calls the one the CLI is named after", async () => {
  const manifest = {
    name: "acme",
    bin: { acme: "./acme.js", "acme-admin": "./admin.js" },
    agentcli: { docs: "docs" },
  };

  expect(skillHeaderOf(await cliWith(manifest, { name: "acme-admin" })).body).toContain(
    '!`acme-admin --version 2>&1 || echo "acme-admin: not installed"`',
  );
  const undeclared = await cliWith(manifest, { name: "acme-ops" });
  expect(() => skillHeaderOf(undeclared)).toThrow(
    /declares no bin "acme-ops"; its bins are acme, acme-admin/,
  );
});

test("a package with no bin or no docs folder, or a CLI given a version, has no Skill Header", async () => {
  const noBin = await cliWith({ name: "acme", agentcli: { docs: "docs" } });
  const noDocs = await cliWith({ name: "acme", bin: "./acme.js" });
  const versioned = createCli({ name: "acme", version: "1.0.0", commands: {} });

  expect(() => skillHeaderOf(noBin)).toThrow(/declares no "bin"/);
  expect(() => skillHeaderOf(noDocs)).toThrow(/declares no "agentcli\.docs"/);
  expect(() => skillHeaderOf(versioned)).toThrow(
    /create "acme" with createCli's packageFrom option/,
  );
});
