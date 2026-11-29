import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

import { tempDir } from "../../../scripts/temp-dir.ts";
import { createCli, defineCommand, isShipped } from "../src/index.ts";

const about = defineCommand({
  description: "Show what the CLI knows about itself.",
  input: z.object({}),
  examples: [{ input: {} }],
  run: (_input, ctx) => ctx.cli,
});

interface Layout {
  readonly manifest: Readonly<Record<string, unknown>>;
  readonly files?: Readonly<Record<string, string>>;
}

async function packageWith({ manifest, files = {} }: Layout): Promise<string> {
  const dir = join(await tempDir("agentcli-package-"), "acme");
  await mkdir(dir);
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "acme", ...manifest }));
  for (const [file, content] of Object.entries(files)) {
    await mkdir(join(dir, file, ".."), { recursive: true });
    await writeFile(join(dir, file), content);
  }
  return dir;
}

test("ctx.cli names the CLI, its version and package name from package.json, its package folder and its docs folder", async () => {
  const dir = await packageWith({
    manifest: { version: "2.3.4", files: ["docs"], agentcli: { docs: "docs" } },
    files: { "docs/README.md": "# Guide\n" },
  });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { about } });

  const { data } = await cli.run(["about"]);

  expect(data).toEqual({
    name: "acme",
    version: "2.3.4",
    packageName: "acme",
    packageDir: dir,
    registry: null,
    docs: join(dir, "docs"),
    changelog: null,
  });
});

test("cli.info is what every command gets as ctx.cli", async () => {
  const dir = await packageWith({
    manifest: { version: "2.3.4", publishConfig: { registry: "https://npm.acme.dev/" } },
  });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { about } });

  expect(cli.info).toEqual({
    name: "acme",
    version: "2.3.4",
    packageName: "acme",
    packageDir: dir,
    registry: "https://npm.acme.dev/",
    docs: null,
    changelog: null,
  });
  expect((await cli.run(["about"])).data).toEqual(cli.info);
});

test("ctx.cli holds absolute paths for a relative packageDir", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", files: ["docs"], agentcli: { docs: "docs" } },
    files: { "docs/README.md": "" },
  });
  const cli = createCli({
    name: "acme",
    packageDir: relative(process.cwd(), dir),
    commands: { about },
  });

  const { data } = await cli.run(["about"]);

  expect(data).toMatchObject({ packageDir: dir, docs: join(dir, "docs") });
});

test("ctx.cli of a CLI given a version has no package folder and no docs", async () => {
  const cli = createCli({ name: "acme", version: "1.0.0", commands: { about } });

  const { data } = await cli.run(["about"]);

  expect(data).toEqual({
    name: "acme",
    version: "1.0.0",
    packageName: null,
    packageDir: null,
    registry: null,
    docs: null,
    changelog: null,
  });
});

test("ctx.cli of a package without agentcli.docs has no docs", async () => {
  const dir = await packageWith({ manifest: { version: "1.0.0" } });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { about } });

  const { data } = await cli.run(["about"]);

  expect(data).toEqual({
    name: "acme",
    version: "1.0.0",
    packageName: "acme",
    packageDir: dir,
    registry: null,
    docs: null,
    changelog: null,
  });
});

test("ctx.cli of a package whose manifest names no package has no package name", async () => {
  const dir = await packageWith({ manifest: { name: undefined, version: "1.0.0" } });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { about } });

  const { data } = await cli.run(["about"]);

  expect(data).toMatchObject({ packageName: null });
});

test("ctx.cli's registry is publishConfig.registry, unless createCli names one", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", publishConfig: { registry: "https://npm.acme.dev/" } },
  });
  const read = createCli({ name: "acme", packageDir: dir, commands: { about } });
  const given = createCli({
    name: "acme",
    packageDir: dir,
    registry: "https://mirror.acme.dev/",
    commands: { about },
  });
  const versioned = createCli({
    name: "acme",
    version: "1.0.0",
    registry: "https://mirror.acme.dev/",
    commands: { about },
  });

  expect((await read.run(["about"])).data).toMatchObject({ registry: "https://npm.acme.dev/" });
  expect((await given.run(["about"])).data).toMatchObject({ registry: "https://mirror.acme.dev/" });
  expect((await versioned.run(["about"])).data).toMatchObject({
    registry: "https://mirror.acme.dev/",
  });
});

test("--version prints the version package.json declares, with no docs or changelog when none is declared", async () => {
  const dir = await packageWith({ manifest: { version: "2.3.4" } });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { about } });

  expect((await cli.run(["--version"])).data).toEqual({
    version: "2.3.4",
    docs: null,
    changelog: null,
  });
  expect((await cli.run(["--version"], { isTTY: true })).stdout).toBe("2.3.4");
});

test("--version names the docs folder's absolute path, as JSON piped and as a second line on a TTY", async () => {
  const dir = await packageWith({
    manifest: { version: "2.3.4", files: ["docs"], agentcli: { docs: "docs" } },
    files: { "docs/README.md": "# Acme\n" },
  });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { about } });

  const piped = await cli.run(["--version"]);
  const tty = await cli.run(["--version"], { isTTY: true });

  expect(piped.stdout).toBe(
    JSON.stringify({ version: "2.3.4", docs: join(dir, "docs"), changelog: null }),
  );
  expect(tty.stdout).toBe(`2.3.4\ndocs ${join(dir, "docs")}`);
});

test("--version names the changelog's absolute path, as JSON piped and as a line after docs on a TTY", async () => {
  const dir = await packageWith({
    manifest: {
      version: "2.3.4",
      files: ["docs", "CHANGELOG.md"],
      agentcli: { docs: "docs", changelog: "./CHANGELOG.md" },
    },
    files: { "docs/README.md": "# Acme\n", "CHANGELOG.md": "# Changelog\n" },
  });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { about } });

  const piped = await cli.run(["--version"]);
  const tty = await cli.run(["--version"], { isTTY: true });
  const self = await cli.run(["about"]);

  expect(piped.stdout).toBe(
    JSON.stringify({
      version: "2.3.4",
      docs: join(dir, "docs"),
      changelog: join(dir, "CHANGELOG.md"),
    }),
  );
  expect(tty.stdout).toBe(
    `2.3.4\ndocs ${join(dir, "docs")}\nchangelog ${join(dir, "CHANGELOG.md")}`,
  );
  expect(self.data).toMatchObject({ changelog: join(dir, "CHANGELOG.md") });
});

test("--version on a TTY names a changelog declared without a docs folder", async () => {
  const dir = await packageWith({
    manifest: { version: "2.3.4", agentcli: { changelog: "CHANGES.md" } },
    files: { "CHANGES.md": "anything at all" },
  });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { about } });

  const tty = await cli.run(["--version"], { isTTY: true });

  expect(tty.stdout).toBe(`2.3.4\nchangelog ${join(dir, "CHANGES.md")}`);
});

// The @ts-expect-error lines are the assertions: typecheck fails if one stops being an error.
test("createCli takes a name and exactly one of version or packageDir", () => {
  const options = (config: Parameters<typeof createCli>[0]) => config;

  // @ts-expect-error the version comes from package.json when packageDir is given
  options({ name: "acme", version: "1.0.0", packageDir: ".", commands: { about } });
  // @ts-expect-error a CLI needs a version or a packageDir
  options({ name: "acme", commands: { about } });
  // @ts-expect-error a CLI needs a name with packageDir
  options({ packageDir: ".", commands: { about } });
  // @ts-expect-error a CLI needs a name with version
  options({ version: "1.0.0", commands: { about } });

  expect(options({ name: "acme", packageDir: ".", commands: { about } }).packageDir).toBe(".");
});

const createFrom = (dir: string) => () =>
  createCli({ name: "acme", packageDir: dir, commands: { about } });

const invalidPackage = (...lines: readonly string[]) =>
  new Error(["Invalid package.json:", ...lines.map((line) => `  ${line}`)].join("\n"));

test("an agentcli.docs that is not a path fails createCli, naming the field", async () => {
  const dir = await packageWith({ manifest: { version: "1.0.0", agentcli: { docs: ["docs"] } } });

  expect(createFrom(dir)).toThrow(/^Invalid package\.json:\n {2}.*agentcli\.docs/);
});

test("a declared docs folder that does not exist fails createCli", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", agentcli: { docs: "docs" } },
    files: { "doc/guide.md": "" },
  });

  expect(createFrom(dir)).toThrow(invalidPackage(`Docs folder "docs" does not exist.`));
});

test("a declared docs path that is a file fails createCli", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", agentcli: { docs: "docs" } },
    files: { docs: "not a folder" },
  });

  expect(createFrom(dir)).toThrow(invalidPackage(`Docs folder "docs" does not exist.`));
});

test("a docs folder that package.json files does not ship fails createCli", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", files: ["dist", "docs-old"], agentcli: { docs: "docs" } },
    files: { "docs/README.md": "" },
  });

  expect(createFrom(dir)).toThrow(
    invalidPackage(`"docs" is not in "files", so the published package lacks it.`),
  );
});

test("a docs folder without a README.md fails createCli, along with its other issues", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", files: ["dist"], agentcli: { docs: "docs" } },
    files: { "docs/guide.md": "", "docs/deep/README.md": "" },
  });

  expect(createFrom(dir)).toThrow(
    invalidPackage(
      `"docs" is not in "files", so the published package lacks it.`,
      `Docs folder "docs" has no README.md, the file a Skill tells agents to read first.`,
    ),
  );
});

test.each([
  ["a parent folder", ["share"], "share/docs"],
  ["the path itself", ["./docs/"], "docs"],
  ["a glob", ["doc?"], "docs"],
  ["no files field", undefined, "./docs/"],
])("a docs folder covered by %s does not fail createCli", async (_, files, docs) => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", ...(files && { files }), agentcli: { docs } },
    files: { "share/docs/README.md": "", "docs/README.md": "" },
  });

  expect(createFrom(dir)).not.toThrow();
});

test.each([
  ["malformed", "skills/acme"],
  ["naming folders that do not exist or ship", ["skills/acme", "extra/acme"]],
])("agentcli.skills %s is ignored", async (_, skills) => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", files: ["docs"], agentcli: { skills, docs: "docs" } },
    files: { "docs/README.md": "" },
  });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { about } });

  const { data } = await cli.run(["about"]);

  expect(data).toEqual({
    name: "acme",
    version: "1.0.0",
    packageName: "acme",
    packageDir: dir,
    registry: null,
    docs: join(dir, "docs"),
    changelog: null,
  });
});

test("command issues and package.json issues are reported together", async () => {
  const dir = await packageWith({ manifest: { version: "1.0.0", agentcli: { docs: "docs" } } });
  const bare = defineCommand({
    description: "",
    input: z.object({}),
    examples: [{ input: {} }],
    run: () => null,
  });

  expect(() => createCli({ name: "acme", packageDir: dir, commands: { bare } })).toThrow(
    new Error(
      [
        "Invalid command definitions:",
        "  bare: Command has no description.",
        "Invalid package.json:",
        `  Docs folder "docs" does not exist.`,
      ].join("\n"),
    ),
  );
});

test("a package.json without a version fails createCli, naming the file and the field", async () => {
  const dir = await packageWith({ manifest: {} });

  expect(createFrom(dir)).toThrow(
    `Invalid package.json:\n  ${join(dir, "package.json")}: version: `,
  );
});

test("a packageDir without package.json fails createCli, naming the file", async () => {
  const dir = await tempDir("agentcli-package-");

  expect(createFrom(dir)).toThrow(
    invalidPackage(`${join(dir, "package.json")} cannot be read: it does not exist.`),
  );
});

test("a package.json that is not JSON fails createCli, naming the file", async () => {
  const dir = await tempDir("agentcli-package-");
  await writeFile(join(dir, "package.json"), "{ version: 1 ");

  expect(createFrom(dir)).toThrow(
    `Invalid package.json:\n  ${join(dir, "package.json")} is not JSON: `,
  );
});

test("a docs folder outside the package fails createCli, even when files covers it", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", files: ["../shared-docs"], agentcli: { docs: "../shared-docs" } },
  });
  await mkdir(join(dir, "../shared-docs"), { recursive: true });
  await writeFile(join(dir, "../shared-docs/README.md"), "");

  expect(createFrom(dir)).toThrow(
    invalidPackage(`Docs folder "../shared-docs" is outside the package, so it cannot ship.`),
  );
});

test("a docs folder linked to a folder outside the package fails createCli", async () => {
  const outside = await tempDir("agentcli-outside-");
  await writeFile(join(outside, "README.md"), "");
  const dir = await packageWith({
    manifest: { version: "1.0.0", files: ["docs"], agentcli: { docs: "docs" } },
  });
  await symlink(outside, join(dir, "docs"));

  expect(createFrom(dir)).toThrow(
    invalidPackage(`Docs folder "docs" is outside the package, so it cannot ship.`),
  );
});

test("a docs folder linked inside a linked package folder is accepted", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", files: ["docs"], agentcli: { docs: "docs" } },
    files: { "real-docs/README.md": "" },
  });
  await symlink(join(dir, "real-docs"), join(dir, "docs"));
  const linked = join(await tempDir("agentcli-link-"), "pkg");
  await symlink(dir, linked);

  expect(createFrom(linked)).not.toThrow();
});

test.each([
  ["equal to an entry", "skills/acme", ["skills/acme"], true],
  ["under a parent folder entry", "skills/acme", ["./skills/"], true],
  ["written with ./ and a trailing slash", "./skills/acme/", ["skills/acme"], true],
  ["covered by a glob, unmatched", "skills/acme", ["dist/*"], true],
  ["in a package with no files field", "skills/acme", undefined, true],
  ["beside a folder that only shares its prefix", "skills/acme", ["skills/ac"], false],
  ["under no entry", "skills/acme", ["dist", "skills/acme-admin"], false],
] as const)("isShipped: a path %s is %s", (_, path, files, shipped) => {
  expect(isShipped(path, files)).toBe(shipped);
});

test("a declared changelog that does not exist fails createCli", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", agentcli: { changelog: "CHANGELOG.md" } },
  });

  expect(createFrom(dir)).toThrow(invalidPackage(`Changelog "CHANGELOG.md" does not exist.`));
});

test("a declared changelog that is a folder fails createCli", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", agentcli: { changelog: "changes" } },
    files: { "changes/1.0.0.md": "" },
  });

  expect(createFrom(dir)).toThrow(invalidPackage(`Changelog "changes" is not a file.`));
});

test("a changelog outside the package fails createCli, even when files covers it", async () => {
  const dir = await packageWith({
    manifest: {
      version: "1.0.0",
      files: ["../CHANGELOG.md"],
      agentcli: { changelog: "../CHANGELOG.md" },
    },
  });
  await writeFile(join(dir, "../CHANGELOG.md"), "");

  expect(createFrom(dir)).toThrow(
    invalidPackage(`Changelog "../CHANGELOG.md" is outside the package, so it cannot ship.`),
  );
});

test("a changelog linked to a file outside the package fails createCli", async () => {
  const outside = join(await tempDir("agentcli-outside-"), "CHANGELOG.md");
  await writeFile(outside, "");
  const dir = await packageWith({
    manifest: { version: "1.0.0", agentcli: { changelog: "CHANGELOG.md" } },
  });
  await symlink(outside, join(dir, "CHANGELOG.md"));

  expect(createFrom(dir)).toThrow(
    invalidPackage(`Changelog "CHANGELOG.md" is outside the package, so it cannot ship.`),
  );
});

test("a changelog that package.json files does not ship fails createCli, along with the docs folder's issues", async () => {
  const dir = await packageWith({
    manifest: {
      version: "1.0.0",
      files: ["dist", "docs"],
      agentcli: { docs: "docs", changelog: "CHANGELOG.md" },
    },
    files: { "docs/guide.md": "", "CHANGELOG.md": "" },
  });

  expect(createFrom(dir)).toThrow(
    invalidPackage(
      `Docs folder "docs" has no README.md, the file a Skill tells agents to read first.`,
      `"CHANGELOG.md" is not in "files", so the published package lacks it.`,
    ),
  );
});

test.each([
  ["a parent folder", ["share"], "share/CHANGES.txt"],
  ["the path itself", ["./CHANGELOG.md"], "CHANGELOG.md"],
  ["a glob", ["*.md"], "CHANGELOG.md"],
  ["no files field", undefined, "./CHANGELOG.md"],
])("a changelog covered by %s does not fail createCli", async (_, files, changelog) => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", ...(files && { files }), agentcli: { changelog } },
    files: { "share/CHANGES.txt": "", "CHANGELOG.md": "" },
  });

  expect(createFrom(dir)).not.toThrow();
});

test("an agentcli.changelog that is not a path fails createCli, naming the field", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", agentcli: { changelog: ["CHANGELOG.md"] } },
  });

  expect(createFrom(dir)).toThrow(/^Invalid package\.json:\n {2}.*agentcli\.changelog/);
});
