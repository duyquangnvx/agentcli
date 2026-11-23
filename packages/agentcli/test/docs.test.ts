import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { z } from "zod";
import { createCli, defineCommand } from "../src/index.ts";

const ping = defineCommand({
  description: "Answer pong.",
  input: z.object({}),
  examples: [{ input: {} }],
  run: () => "pong",
});

const status = defineCommand({
  description: "Show the status.",
  input: z.object({}),
  examples: [{ input: {} }],
  run: () => "ok",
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
  for (const [file, content] of Object.entries({
    "skills/acme/SKILL.md": "",
    "docs/README.md": "# Acme\n",
    ...files,
  })) {
    await mkdir(join(dir, file, ".."), { recursive: true });
    await writeFile(join(dir, file), content);
  }
  return dir;
}

test("root --help ends with the docs folder and each top-level file's first heading, by name", async () => {
  const dir = await packageWith({
    "docs/store.md": "Intro line\n\n# The store\n\n## Layout\n",
    "docs/auth.md": "## Signing in ##\n",
    "docs/notes.md": "no heading",
    "docs/deep/nested.md": "# Nested\n",
    "docs/image.png": "",
  });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { ping } });

  const { stdout } = await cli.run(["--help"]);

  expect(stdout).toMatch(
    new RegExp(
      `\\n\\nDocs: ${join(dir, "docs")}\\n  README\\.md  Acme\\n  auth\\.md    Signing in\\n  notes\\.md\\n  store\\.md   The store$`,
    ),
  );
});

test("root --help lists no file from a folder inside the docs folder", async () => {
  const dir = await packageWith({ "docs/deep/nested.md": "# Nested\n" });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { ping } });

  const { stdout } = await cli.run(["--help"]);

  expect(stdout.endsWith(`\n\nDocs: ${join(dir, "docs")}\n  README.md  Acme`)).toBe(true);
});

test("root --help names no Skills, and a group's help names no docs", async () => {
  const dir = await packageWith({ "docs/store.md": "# The store\n" });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { ping, admin: { status } } });

  const root = await cli.run(["--help"]);
  const group = await cli.run(["admin", "--help"]);

  expect(root.stdout).not.toMatch(/skill/i);
  expect(group.stdout).not.toContain("Docs:");
});

test("root --help of a CLI without docs names no docs", async () => {
  const cli = createCli({ name: "acme", version: "1.0.0", commands: { ping } });

  const { stdout } = await cli.run(["--help"]);

  expect(stdout).not.toContain("Docs:");
});

test("root --schema names the docs folder and its files' headings, and no Skills", async () => {
  const dir = await packageWith({
    "docs/store.md": "# The store\n",
    "docs/notes.md": "no heading",
  });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { ping, admin: { status } } });

  const root = await cli.run(["--schema"]);
  const group = await cli.run(["admin", "--schema"]);

  expect(root.data).toMatchObject({
    docs: {
      path: join(dir, "docs"),
      files: [
        { path: "README.md", title: "Acme" },
        { path: "notes.md", title: null },
        { path: "store.md", title: "The store" },
      ],
    },
  });
  expect(root.data).not.toHaveProperty("skills");
  expect(group.data).not.toHaveProperty("docs");
});

test("root --schema of a CLI without packageDir has no docs", async () => {
  const cli = createCli({ name: "acme", version: "1.0.0", commands: { ping } });

  const { data } = await cli.run(["--schema"]);

  expect(data).not.toHaveProperty("docs");
});

test("a file's title skips headings inside fenced code blocks, and keeps a # that ends a word", async () => {
  const dir = await packageWith({
    "docs/fenced.md":
      "Intro\n\n```sh\n# a shell comment\n```\n\n~~~\n# another\n~~~\n\n## Real title\n",
    "docs/csharp.md": "# Using C#\n",
    "docs/closed.md": "# Closed title ##\n",
  });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { ping } });

  const { data } = await cli.run(["--schema"]);

  expect(data).toMatchObject({
    docs: {
      files: [
        { path: "README.md", title: "Acme" },
        { path: "closed.md", title: "Closed title" },
        { path: "csharp.md", title: "Using C#" },
        { path: "fenced.md", title: "Real title" },
      ],
    },
  });
});

test("a fence line with text after it does not close the block it is in", async () => {
  const dir = await packageWith({
    "docs/nested.md": "```md\n```still code\n# Fake\n```\n# Real\n",
    "docs/tilde.md": "~~~~\n~~~\n# Fake\n~~~~ text\n# Fake too\n~~~~\n# Real\n",
  });
  const cli = createCli({ name: "acme", packageDir: dir, commands: { ping } });

  const { data } = await cli.run(["--schema"]);

  expect(data).toMatchObject({
    docs: {
      files: [
        { path: "README.md", title: "Acme" },
        { path: "nested.md", title: "Real" },
        { path: "tilde.md", title: "Real" },
      ],
    },
  });
});
