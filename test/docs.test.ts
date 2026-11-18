import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { z } from "zod";
import { createCli, defineCommand } from "../src/index.ts";

const ping = defineCommand({
  description: "Answer pong",
  input: z.object({}),
  examples: [{ input: {} }],
  run: () => "pong",
});

async function packageWith(files: Readonly<Record<string, string>>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "agentcli-docs-"));
  const manifest = {
    name: "acme",
    version: "1.0.0",
    files: ["skills", "docs"],
    agentcli: { skills: ["skills/acme"], docs: "docs" },
  };
  await writeFile(join(dir, "package.json"), JSON.stringify(manifest));
  for (const [file, content] of Object.entries({ "skills/acme/SKILL.md": "", ...files })) {
    await mkdir(join(dir, file, ".."), { recursive: true });
    await writeFile(join(dir, file), content);
  }
  return dir;
}

test("root --help ends with the docs folder and each top-level file's first heading", async () => {
  const dir = await packageWith({
    "docs/store.md": "Intro line\n\n# The store\n\n## Layout\n",
    "docs/auth.md": "## Signing in\n",
    "docs/deep/nested.md": "# Nested\n",
  });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { ping } });

  const { stdout } = await cli.run(["--help"]);

  const docs = `\n\nDocs: ${join(dir, "docs")}\n  auth.md   Signing in\n  store.md  The store`;
  expect(stdout.trimEnd().slice(-docs.length)).toBe(docs);
});

test("root --help of a CLI without docs names no docs", async () => {
  const cli = createCli({ name: "acme", version: "1.0.0", commands: { ping } });

  const { stdout } = await cli.run(["--help"]);

  expect(stdout).not.toContain("Docs:");
});

test("root --schema names the docs folder, its files' headings, and the Skills", async () => {
  const dir = await packageWith({
    "docs/store.md": "# The store\n",
    "docs/notes.md": "no heading",
  });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { ping } });

  const { data } = await cli.run(["--schema"]);

  expect(data).toMatchObject({
    docs: {
      path: join(dir, "docs"),
      files: [
        { path: "notes.md", title: null },
        { path: "store.md", title: "The store" },
      ],
    },
    skills: [{ name: "acme", path: join(dir, "skills/acme") }],
  });
});

test("root --schema of a CLI without packageDir has no docs and no Skills", async () => {
  const cli = createCli({ name: "acme", version: "1.0.0", commands: { ping } });

  const { data } = await cli.run(["--schema"]);

  expect(data).not.toHaveProperty("docs");
  expect(data).toMatchObject({ skills: [] });
});
