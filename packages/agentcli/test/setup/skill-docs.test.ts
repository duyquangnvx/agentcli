import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join, relative } from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

import { DOCS, isGone, readJson, runOn, setUpAt, skillText } from "./machine.ts";

const entriesUnder = async (dir: string, below = ""): Promise<string[]> => {
  const entries = await readdir(join(dir, below), { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(below, entry.name);
      return entry.isDirectory() ? [path, ...(await entriesUnder(dir, path))] : [path];
    }),
  );
  return nested.flat();
};

const entryHashText = async (dir: string, path: string): Promise<(string | Buffer)[]> => {
  const full = join(dir, path);
  const stats = await lstat(full);
  if (stats.isSymbolicLink()) return [`l\0${path}\0${await readlink(full)}\0`];
  if (stats.isFile()) return [`f\0${path}\0${stats.size}\0`, await readFile(full)];
  return [`${stats.isDirectory() ? "d" : "o"}\0${path}\0`];
};

const hashAsSkillsJsonRecordsIt = async (dir: string): Promise<string> => {
  const hash = createHash("sha256");
  for (const path of (await entriesUnder(dir)).toSorted()) {
    for (const part of await entryHashText(dir, path)) hash.update(part);
  }
  return hash.digest("hex");
};

const SkillsRecordShape = z.object({
  version: z.string(),
  skills: z.object({ tracker: z.object({ hash: z.string() }).loose() }).loose(),
});

const TWO_SKILLS = ["skills/tracker", "skills/tracker-admin"];

test("setup copies each Skill as the package ships it, with no docs link", async () => {
  const m = await setUpAt("1.0.0", TWO_SKILLS, {}, { docs: true });

  for (const name of ["tracker", "tracker-admin"]) {
    expect(await readdir(m.copyOf(name))).toEqual(["SKILL.md"]);
    expect(await readdir(m.linkOf(name))).toEqual(["SKILL.md"]);
  }
});

test("update replaces a copy an older setup placed with a docs link, as its own, dropping the link", async () => {
  const m = await setUpAt("1.0.0", TWO_SKILLS, {}, { docs: true });
  const copy = m.copyOf("tracker");
  await symlink(relative(copy, join(m.packageDir, DOCS)), join(copy, DOCS), "dir");
  const record = SkillsRecordShape.parse(await readJson(m.recordPath));
  const tracker = record.skills.tracker;
  const recorded = {
    ...record,
    skills: {
      ...record.skills,
      tracker: { ...tracker, hash: await hashAsSkillsJsonRecordsIt(copy) },
    },
  };
  await writeFile(m.recordPath, JSON.stringify(recorded));
  m.release("2.0.0", TWO_SKILLS);

  const r = await runOn(m, ["update"]);

  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { overwritten: [] } });
  expect(await isGone(join(copy, DOCS))).toBe(true);
  expect(await skillText(copy)).toBe("skill of 2.0.0");
});

test("update installs a Skill that holds a docs folder of its own, as the package ships it", async () => {
  const m = await setUpAt(
    "1.0.0",
    TWO_SKILLS,
    {},
    {
      docs: true,
      afterInstall: async (dir, version) => {
        if (version !== "2.0.0") return;
        await mkdir(join(dir, "skills/tracker", DOCS));
        await writeFile(join(dir, "skills/tracker", DOCS, "notes.md"), "# Notes\n");
      },
    },
  );
  m.release("2.0.0", TWO_SKILLS);

  const r = await runOn(m, ["update"]);

  expect(r.error).toBeUndefined();
  expect(await readdir(join(m.copyOf("tracker"), DOCS))).toEqual(["notes.md"]);
});

test("update fails as SKILL_MISSING when a file stands where the installed Skills' folder belongs", async () => {
  const m = await setUpAt(
    "1.0.0",
    TWO_SKILLS,
    {},
    {
      afterInstall: async (dir, version) => {
        if (version !== "2.0.0") return;
        await rm(join(dir, "skills"), { recursive: true });
        await writeFile(join(dir, "skills"), "not a folder");
      },
    },
  );
  m.release("2.0.0", TWO_SKILLS);

  const r = await runOn(m, ["update"]);
  expect(r.error?.code).toBe("SKILL_MISSING");
  expect(await skillText(m.copyOf("tracker"))).toBe("skill of 1.0.0");
});

test("update fails as SKILL_MISSING when the installed Skills' folder is a symlink loop", async () => {
  const m = await setUpAt(
    "1.0.0",
    TWO_SKILLS,
    {},
    {
      afterInstall: async (dir, version) => {
        if (version !== "2.0.0") return;
        await rm(join(dir, "skills"), { recursive: true });
        await symlink("skills", join(dir, "skills"), "dir");
      },
    },
  );
  m.release("2.0.0", TWO_SKILLS);

  const r = await runOn(m, ["update"]);
  expect(r.error?.code).toBe("SKILL_MISSING");
  expect(await skillText(m.copyOf("tracker"))).toBe("skill of 1.0.0");
});
