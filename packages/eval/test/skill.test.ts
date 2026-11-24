import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { expect, test } from "vitest";

import { checkSkill, installSkill } from "../src/skill.ts";

const TODO_SKILLS = ["skills/todo"];

interface Layout {
  readonly docs?: string;
  readonly files?: Readonly<Record<string, string>>;
  readonly links?: Readonly<Record<string, string>>;
}

/** A repo-like folder with an example at `examples/todo`, its Skill, its docs and an `outside.md` beside the example. */
async function example({ docs = "docs", files = {}, links = {} }: Layout = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "eval-skill-"));
  const dir = join(root, "examples", "todo");
  const all: Record<string, string> = {
    "todo.ts": "",
    "package.json": JSON.stringify({ agentcli: { skills: ["skills/todo"], docs } }),
    "skills/todo/SKILL.md": "---\nname: todo\n---\nSee [docs/store.md](docs/store.md).\n",
    "docs/store.md": "# Store\n",
    "../outside.md": "secret\n",
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  for (const [path, target] of Object.entries(links)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await symlink(target, join(dir, path));
  }
  return join(dir, "todo.ts");
}

test("a Skill and docs inside the example install with the docs as the Skill's docs/, links inside followed", async () => {
  const entry = await example({
    files: { "docs/shared/notes.md": "notes\n" },
    links: { "skills/todo/notes.md": "../../docs/shared/notes.md" },
  });
  const checked = await checkSkill(dirname(entry), TODO_SKILLS);
  if (checked.kind !== "ok") throw new Error(checked.reason);
  const work = await mkdtemp(join(tmpdir(), "eval-work-"));
  await installSkill(checked.source, work);
  const installed = join(work, ".claude", "skills", "todo");
  expect(await readFile(join(installed, "docs", "store.md"), "utf8")).toBe("# Store\n");
  expect(await readFile(join(installed, "notes.md"), "utf8")).toBe("notes\n");
});

test("docs declared outside the example, absolute, or not a folder are refused", async () => {
  for (const [docs, reason] of [
    ["../outside", 'its docs folder "../outside" is not a folder inside the example'],
    ["/etc", 'its docs folder "/etc" is not a folder inside the example'],
    ["docs/store.md", 'its docs folder "docs/store.md" is not a folder'],
    ["missing", 'its docs folder "missing" is not a folder'],
  ] as const) {
    expect(await checkSkill(dirname(await example({ docs })), TODO_SKILLS)).toEqual({
      kind: "unsafe",
      reason,
    });
  }
});

test("a docs folder that is a link leading outside the example is refused", async () => {
  const entry = await example({
    docs: "linked",
    files: { "../shelf/a.md": "a\n" },
    links: { linked: "../shelf" },
  });
  expect(await checkSkill(dirname(entry), TODO_SKILLS)).toEqual({
    kind: "unsafe",
    reason: 'its docs folder "linked" is not a folder inside the example after following links',
  });
});

test("a link anywhere in the Skill or the docs whose target leaves the example is refused before anything is copied", async () => {
  const inSkill = await example({
    links: { "skills/todo/deep/leak.md": "../../../../outside.md" },
  });
  expect(await checkSkill(dirname(inSkill), TODO_SKILLS)).toEqual({
    kind: "unsafe",
    reason: "skills/todo/deep/leak.md links outside the example",
  });
  const inDocs = await example({ links: { "docs/leak": "../.." } });
  expect(await checkSkill(dirname(inDocs), TODO_SKILLS)).toEqual({
    kind: "unsafe",
    reason: "docs/leak links outside the example",
  });
});

test("a link inside the example to a folder holding it, or to nothing, is refused", async () => {
  const loop = await example({ links: { "skills/todo/loop": ".." } });
  expect(await checkSkill(dirname(loop), TODO_SKILLS)).toEqual({
    kind: "unsafe",
    reason: "skills/todo/loop links to a folder holding it",
  });
  const dangling = await example({ links: { "skills/todo/gone.md": "nowhere.md" } });
  expect(await checkSkill(dirname(dangling), TODO_SKILLS)).toEqual({
    kind: "unsafe",
    reason: "skills/todo/gone.md links to nothing",
  });
});

test("a Skill folder that is a link inside the example installs under its declared name, as setup's checks of a published package are not eval's", async () => {
  const entry = await example({ files: { "alt/SKILL.md": "---\nname: todo\n---\n" } });
  const skillDir = join(entry, "..", "skills", "todo");
  await rm(skillDir, { recursive: true });
  await symlink("../alt", skillDir);
  const checked = await checkSkill(dirname(entry), TODO_SKILLS);
  if (checked.kind !== "ok") throw new Error(checked.reason);
  const work = await mkdtemp(join(tmpdir(), "eval-work-"));
  await installSkill(checked.source, work);
  expect(await readFile(join(work, ".claude", "skills", "todo", "SKILL.md"), "utf8")).toBe(
    "---\nname: todo\n---\n",
  );
});

test("a Skill reached through a skills/ link leading outside the example is refused", async () => {
  const entry = await example({ files: { "../shelf/todo/SKILL.md": "---\nname: todo\n---\n" } });
  const skills = join(entry, "..", "skills");
  await rm(skills, { recursive: true });
  await symlink("../shelf", skills);
  expect(await checkSkill(dirname(entry), TODO_SKILLS)).toEqual({
    kind: "unsafe",
    reason: "its skills/todo is not a folder inside the example after following links",
  });
});
