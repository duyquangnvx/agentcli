import { mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { DOCS, isGone, runOn, setUpAt, skillText } from "./machine.ts";

const TWO_SKILLS = ["skills/tracker", "skills/tracker-admin"];

test("setup copies each Skill as the package ships it, with no docs link", async () => {
  const m = await setUpAt("1.0.0", TWO_SKILLS, {}, { docs: true });

  for (const name of ["tracker", "tracker-admin"]) {
    expect(await readdir(m.copyOf(name))).toEqual(["SKILL.md"]);
    expect(await readdir(m.linkOf(name))).toEqual(["SKILL.md"]);
  }
});

test("update replaces a copy that holds a docs link from an older setup with one that does not", async () => {
  const m = await setUpAt("1.0.0", TWO_SKILLS, {}, { docs: true });
  await symlink(join(m.packageDir, DOCS), join(m.copyOf("tracker"), DOCS), "dir");
  m.release("2.0.0", TWO_SKILLS);

  const r = await runOn(m, ["update"]);

  expect(r.error).toBeUndefined();
  expect(await isGone(join(m.copyOf("tracker"), DOCS))).toBe(true);
  expect(await skillText(m.copyOf("tracker"))).toBe("skill of 2.0.0");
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
