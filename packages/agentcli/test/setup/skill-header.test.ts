import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import { skillHeaderOf } from "../../src/setup/index.ts";
import { scratch } from "./machine.ts";

const packageWith = async (manifest: Readonly<Record<string, unknown>>): Promise<string> => {
  const dir = await scratch();
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify({ version: "1.0.0", ...manifest }));
  return dir;
};

test("the header runs the bin's --version when the Skill loads, falling back to not installed", async () => {
  const dir = await packageWith({
    name: "acme-cli",
    bin: { acme: "./acme.js" },
    agentcli: { docs: "docs" },
  });

  const { body } = skillHeaderOf(dir);

  expect(body).toContain('!`acme --version 2>&1 || echo "acme: not installed"`');
});

test("the header lets the Skill run --version and read the docs under any node_modules install", async () => {
  const dir = await packageWith({
    name: "@acme/cli",
    bin: { acme: "./acme.js" },
    agentcli: { docs: "./share/docs/" },
  });

  const { frontmatter } = skillHeaderOf(dir);

  expect(frontmatter).toBe(
    "allowed-tools: Bash(acme --version) Read(//**/node_modules/@acme/cli/share/docs/**)",
  );
});

test("the header lets the Skill read a declared changelog under any node_modules install, and ends by telling when to read it", async () => {
  const dir = await packageWith({
    name: "@acme/cli",
    bin: { acme: "./acme.js" },
    agentcli: { docs: "docs", changelog: "./CHANGELOG.md" },
  });

  const { frontmatter, body } = skillHeaderOf(dir);

  expect(frontmatter).toBe(
    "allowed-tools: Bash(acme --version) Read(//**/node_modules/@acme/cli/docs/**) Read(//**/node_modules/@acme/cli/CHANGELOG.md)",
  );
  expect(body).toMatch(
    /When asked what is new in `acme`, or after `acme update`, read the file the `changelog` field above names\.$/,
  );
});

test("the header of a package without a changelog neither allows nor mentions one", async () => {
  const dir = await packageWith({ name: "acme", bin: "./acme.js", agentcli: { docs: "docs" } });

  const { frontmatter, body } = skillHeaderOf(dir);

  expect(frontmatter).not.toContain("CHANGELOG");
  expect(body).not.toContain("changelog");
});

test("the header names README.md as the docs file to read first, or the start file given", async () => {
  const dir = await packageWith({ name: "acme", bin: "./acme.js", agentcli: { docs: "docs" } });

  expect(skillHeaderOf(dir).body).toContain("starting with its `README.md`");
  const admin = skillHeaderOf(dir, { start: "admin.md" }).body;
  expect(admin).toContain("starting with its `admin.md`");
  expect(admin).not.toContain("README.md");
});

test("the header tells an agent that sees the line unrun to run --version itself", async () => {
  const dir = await packageWith({ name: "acme", bin: "./acme.js", agentcli: { docs: "docs" } });

  expect(skillHeaderOf(dir).body).toContain("run `acme --version` yourself");
});

test("the header gives the Setup Line with the registry flag publishConfig or the registry option names", async () => {
  const dir = await packageWith({
    name: "@acme/cli",
    bin: { acme: "./acme.js" },
    agentcli: { docs: "docs" },
    publishConfig: { registry: "https://npm.acme.dev/" },
  });

  expect(skillHeaderOf(dir).body).toContain(
    "run `npx -y --@acme:registry=https://npm.acme.dev/ @acme/cli@latest setup`",
  );
  expect(skillHeaderOf(dir, { registry: "https://mirror.acme.dev/" }).body).toContain(
    "run `npx -y --@acme:registry=https://mirror.acme.dev/ @acme/cli@latest setup`",
  );
});

test("the header says to ask the user to type the Setup Line when a sandbox refuses it, and which Node runs under nvm", async () => {
  const dir = await packageWith({ name: "acme", bin: "./acme.js", agentcli: { docs: "docs" } });

  const { body } = skillHeaderOf(dir);

  expect(body).toMatch(/sandbox refuses it, ask the user to type that line with `!`/);
  expect(body).toMatch(/nvm.*ask which Node their terminal runs/);
});

test("a bin given as a path is named after the package, without its scope", async () => {
  const dir = await packageWith({
    name: "@acme/tool",
    bin: "./tool.js",
    agentcli: { docs: "docs" },
  });

  expect(skillHeaderOf(dir).frontmatter).toContain("Bash(tool --version)");
});

test("a package with several bins needs the bin option, naming one of them", async () => {
  const dir = await packageWith({
    name: "acme",
    bin: { acme: "./acme.js", "acme-admin": "./admin.js" },
    agentcli: { docs: "docs" },
  });

  expect(() => skillHeaderOf(dir)).toThrow(/several bins \(acme, acme-admin\)/);
  expect(() => skillHeaderOf(dir, { bin: "acme-ops" })).toThrow(/no bin "acme-ops"/);
  expect(skillHeaderOf(dir, { bin: "acme-admin" }).body).toContain(
    '!`acme-admin --version 2>&1 || echo "acme-admin: not installed"`',
  );
});

test("a package with no bin or no docs folder has no Skill Header", async () => {
  const noBin = await packageWith({ name: "acme", agentcli: { docs: "docs" } });
  const noDocs = await packageWith({ name: "acme", bin: "./acme.js" });

  expect(() => skillHeaderOf(noBin)).toThrow(/declares no "bin"/);
  expect(() => skillHeaderOf(noDocs)).toThrow(/declares no "agentcli\.docs"/);
});
