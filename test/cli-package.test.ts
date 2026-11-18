import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { expect, test } from "vitest";
import { z } from "zod";
import { createCli, defineCommand } from "../src/index.ts";

const about = defineCommand({
  description: "Show what the CLI knows about itself",
  input: z.object({}),
  examples: [{ input: {} }],
  run: (_input, ctx) => ctx.cli,
});

interface Layout {
  readonly manifest: Record<string, unknown>;
  readonly files?: readonly string[];
}

async function packageWith({ manifest, files = [] }: Layout): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "agentcli-package-"));
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "acme", ...manifest }));
  for (const file of files) {
    await mkdir(join(dir, file, ".."), { recursive: true });
    await writeFile(join(dir, file), "");
  }
  return dir;
}

test("ctx.cli names the CLI, its version from package.json, and its declared Skills and docs", async () => {
  const dir = await packageWith({
    manifest: {
      version: "2.3.4",
      files: ["skills", "docs"],
      agentcli: { skills: ["skills/acme"], docs: "docs" },
    },
    files: ["skills/acme/SKILL.md", "docs/guide.md"],
  });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { about } });

  const { data } = await cli.run(["about"]);

  expect(data).toEqual({
    name: "acme",
    version: "2.3.4",
    packageDir: dir,
    skills: [{ name: "acme", path: join(dir, "skills/acme") }],
    docs: join(dir, "docs"),
  });
});

test("ctx.cli in a CLI without packageDir has no Skills and no docs", async () => {
  const cli = createCli({ name: "acme", version: "1.0.0", commands: { about } });

  const { data } = await cli.run(["about"]);

  expect(data).toEqual({
    name: "acme",
    version: "1.0.0",
    packageDir: null,
    skills: [],
    docs: null,
  });
});

// The @ts-expect-error lines are the assertions: `pnpm typecheck` fails if any of them stops being an error.
test("createCli takes a version or a packageDir, never both, and always a name", () => {
  const options = (config: Parameters<typeof createCli>[0]) => config;

  // @ts-expect-error version comes from package.json when packageDir is given
  options({ name: "acme", version: "1.0.0", packageDir: ".", commands: { about } });
  // @ts-expect-error a CLI needs a version or a packageDir
  options({ name: "acme", commands: { about } });
  // @ts-expect-error name is required with packageDir
  options({ packageDir: ".", commands: { about } });
  // @ts-expect-error name is required with version
  options({ version: "1.0.0", commands: { about } });

  expect(options({ name: "acme", packageDir: ".", commands: { about } }).packageDir).toBe(".");
});

const createFrom = (dir: string) => () =>
  createCli({ name: "acme", packageDir: dir, commands: { about } });

test("an agentcli field of the wrong shape fails createCli", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", agentcli: { skills: "skills/acme" } },
  });

  expect(createFrom(dir)).toThrow(/Invalid package.json:\n.*agentcli\.skills/s);
});

test("a declared Skill folder without SKILL.md fails createCli", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", agentcli: { skills: ["skills/acme"] } },
    files: ["skills/acme/README.md"],
  });

  expect(createFrom(dir)).toThrow(`Invalid package.json:\n  Skill "skills/acme" has no SKILL.md.`);
});

test("two Skills with one base name fail createCli", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", agentcli: { skills: ["skills/acme", "extra/acme"] } },
    files: ["skills/acme/SKILL.md", "extra/acme/SKILL.md"],
  });

  expect(createFrom(dir)).toThrow(
    `Invalid package.json:\n  Skills "skills/acme" and "extra/acme" share the name "acme".`,
  );
});

test("a Skill holding its own docs folder fails createCli", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", agentcli: { skills: ["skills/acme"] } },
    files: ["skills/acme/SKILL.md", "skills/acme/docs/guide.md"],
  });

  expect(createFrom(dir)).toThrow(
    `Invalid package.json:\n  Skill "skills/acme" holds a docs folder; put docs in the folder agentcli.docs declares.`,
  );
});

test("a declared docs folder that does not exist fails createCli", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", agentcli: { docs: "docs" } },
    files: ["doc/guide.md"],
  });

  expect(createFrom(dir)).toThrow(`Invalid package.json:\n  Docs folder "docs" does not exist.`);
});

test("a declared path that package.json files does not ship fails createCli", async () => {
  const dir = await packageWith({
    manifest: {
      version: "1.0.0",
      files: ["dist", "skills/acme-admin"],
      agentcli: { skills: ["skills/acme"], docs: "docs" },
    },
    files: ["skills/acme/SKILL.md", "docs/guide.md"],
  });

  expect(createFrom(dir)).toThrow(
    [
      "Invalid package.json:",
      `  "skills/acme" is not in "files", so the published package lacks it.`,
      `  "docs" is not in "files", so the published package lacks it.`,
    ].join("\n"),
  );
});

test.each([
  ["a parent folder", ["skills", "./docs/"]],
  ["the path itself", ["skills/acme", "docs"]],
  ["a glob", ["skills/*", "doc?"]],
  ["no files field", undefined],
])("a declared path covered by %s does not fail createCli", async (_, files) => {
  const dir = await packageWith({
    manifest: {
      version: "1.0.0",
      ...(files && { files }),
      agentcli: { skills: ["./skills/acme"], docs: "docs/" },
    },
    files: ["skills/acme/SKILL.md", "docs/guide.md"],
  });

  expect(createFrom(dir)).not.toThrow();
});

test("command issues and package.json issues are reported together", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", agentcli: { skills: ["skills/acme"] } },
  });
  const bare = defineCommand({
    description: "",
    input: z.object({}),
    examples: [{ input: {} }],
    run: () => null,
  });

  expect(() => createCli({ name: "acme", packageDir: dir, commands: { bare } })).toThrow(
    [
      "Invalid command definitions:",
      "  bare: Command has no description.",
      "Invalid package.json:",
      `  Skill "skills/acme" has no SKILL.md.`,
    ].join("\n"),
  );
});

test("the example CLI declares its todo Skill and docs", async () => {
  const exampleDir = join(import.meta.dirname, "../example");
  const cli = createCli({ name: "todo", packageDir: exampleDir, commands: { about } });

  const { data } = await cli.run(["about"]);

  expect(data).toMatchObject({
    skills: [{ name: "todo", path: join(exampleDir, "skills/todo") }],
    docs: join(exampleDir, "docs"),
  });
});

test("a Skill whose SKILL.md is a folder fails createCli", async () => {
  const dir = await packageWith({
    manifest: { version: "1.0.0", agentcli: { skills: ["skills/acme"] } },
    files: ["skills/acme/SKILL.md/README.md"],
  });

  expect(createFrom(dir)).toThrow(`Invalid package.json:\n  Skill "skills/acme" has no SKILL.md.`);
});

test("ctx.cli carries absolute Skill and docs paths for a relative packageDir", async () => {
  const dir = await packageWith({
    manifest: {
      version: "1.0.0",
      files: ["skills", "docs"],
      agentcli: { skills: ["skills/acme"], docs: "docs" },
    },
    files: ["skills/acme/SKILL.md", "docs/guide.md"],
  });
  const cli = createCli({
    name: "acme",
    packageDir: relative(process.cwd(), dir),
    commands: { about },
  });

  const { data } = await cli.run(["about"]);

  expect(data).toEqual({
    name: "acme",
    version: "1.0.0",
    packageDir: dir,
    skills: [{ name: "acme", path: join(dir, "skills/acme") }],
    docs: join(dir, "docs"),
  });
});
