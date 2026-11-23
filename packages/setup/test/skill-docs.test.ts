import { lstat, mkdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  DOCS,
  deployDoc,
  isGone,
  readJson,
  runOn,
  scratch,
  setUpAt,
  skillText,
} from "./machine.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, symlink: vi.fn(fs.symlink) };
});

afterEach(() => {
  vi.mocked(symlink).mockRestore();
});

const noSymlink = (): Error =>
  Object.assign(new Error("EPERM: operation not permitted, symlink"), { code: "EPERM" });

const failSymlinks = async (only?: string): Promise<void> => {
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  vi.mocked(symlink).mockImplementation(async (target, path, type) => {
    if (only === undefined || String(path).includes(only)) throw noSymlink();
    return fs.symlink(target, path, type);
  });
};

const docsOf = (dir: string): Promise<string> => readFile(join(dir, DOCS, "deploy.md"), "utf8");

const TWO_SKILLS = ["skills/tracker", "skills/tracker-admin"];

test("setup gives each Skill a docs link to the installed package's docs folder", async () => {
  const m = await setUpAt("1.0.0", TWO_SKILLS, {}, { docs: true });

  for (const name of ["tracker", "tracker-admin"]) {
    const docs = join(m.copyOf(name), DOCS);
    expect(isAbsolute(await readlink(docs))).toBe(false);
    expect(await readFile(join(docs, "deploy.md"), "utf8")).toBe(deployDoc("1.0.0"));
    expect(await readFile(join(m.linkOf(name), DOCS, "deploy.md"), "utf8")).toBe(
      deployDoc("1.0.0"),
    );
  }
});

test("update links the docs of the version it installs, and lists nothing as kept", async () => {
  const m = await setUpAt("1.0.0", TWO_SKILLS, {}, { docs: true });
  m.release("2.0.0", TWO_SKILLS);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { kept: [] } });
  expect(await readFile(join(m.copyOf("tracker"), DOCS, "deploy.md"), "utf8")).toBe(
    deployDoc("2.0.0"),
  );
});

test("where a symlink cannot be made, each Skill's docs is a copy, and update replaces it with the new version's", async () => {
  await failSymlinks();
  const m = await setUpAt("1.0.0", TWO_SKILLS, {}, { docs: true });
  expect((await lstat(join(m.copyOf("tracker"), DOCS))).isDirectory()).toBe(true);
  expect(await docsOf(m.copyOf("tracker"))).toBe(deployDoc("1.0.0"));
  m.release("2.0.0", TWO_SKILLS);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { kept: [] } });
  expect(await docsOf(m.copyOf("tracker"))).toBe(deployDoc("2.0.0"));
  expect(await docsOf(m.linkOf("tracker"))).toBe(deployDoc("2.0.0"));
});

test("a link-folder copy holds the docs as files, which update replaces with the new version's", async () => {
  await failSymlinks(".claude");
  const m = await setUpAt("1.0.0", TWO_SKILLS, {}, { docs: true });
  expect((await lstat(join(m.linkOf("tracker"), DOCS))).isDirectory()).toBe(true);
  m.release("2.0.0", TWO_SKILLS);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { kept: [] } });
  expect(await docsOf(m.linkOf("tracker"))).toBe(deployDoc("2.0.0"));
});

test("update removes a dropped Skill's link-folder copy, whose docs link a copy cannot keep relative", async () => {
  await failSymlinks(".claude");
  const m = await setUpAt("1.0.0", TWO_SKILLS, {}, { docs: true });
  m.release("2.0.0", ["skills/tracker"]);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { kept: [] } });
  expect(await isGone(m.linkOf("tracker-admin"))).toBe(true);
  expect(await isGone(m.copyOf("tracker-admin"))).toBe(true);
});

test("update fails as SKILL_INVALID when an installed Skill holds a docs folder, and leaves the Skills", async () => {
  const m = await setUpAt(
    "1.0.0",
    TWO_SKILLS,
    {},
    {
      docs: true,
      afterInstall: async (dir, version) => {
        if (version === "2.0.0") await mkdir(join(dir, "skills/tracker", DOCS));
      },
    },
  );
  m.release("2.0.0", TWO_SKILLS);

  const r = await runOn(m, ["update"]);
  expect(r.error?.code).toBe("SKILL_INVALID");
  expect(r.error?.details).toEqual({
    issues: [
      `Skill "skills/tracker" holds a docs folder; put docs in the folder agentcli.docs declares.`,
    ],
  });
  expect(await skillText(m.copyOf("tracker"))).toBe("skill of 1.0.0");
});

test("update fails as SKILL_INVALID when the installed docs folder leads outside the package", async () => {
  const outside = await scratch();
  const m = await setUpAt(
    "1.0.0",
    TWO_SKILLS,
    {},
    {
      docs: true,
      afterInstall: async (dir, version) => {
        if (version !== "2.0.0") return;
        await rm(join(dir, DOCS), { recursive: true });
        await symlink(outside, join(dir, DOCS), "dir");
      },
    },
  );
  m.release("2.0.0", TWO_SKILLS);

  const r = await runOn(m, ["update"]);
  expect(r.error?.code).toBe("SKILL_INVALID");
  expect(r.error?.details).toEqual({
    issues: [`Docs folder "docs" is not a folder inside the package after following links.`],
  });
  expect(await skillText(m.copyOf("tracker"))).toBe("skill of 1.0.0");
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

test("update fails as SKILL_INVALID when the installed docs folder is a symlink loop", async () => {
  const m = await setUpAt(
    "1.0.0",
    TWO_SKILLS,
    {},
    {
      docs: true,
      afterInstall: async (dir, version) => {
        if (version !== "2.0.0") return;
        await rm(join(dir, DOCS), { recursive: true });
        await symlink(DOCS, join(dir, DOCS), "dir");
      },
    },
  );
  m.release("2.0.0", TWO_SKILLS);

  const r = await runOn(m, ["update"]);
  expect(r.error?.code).toBe("SKILL_INVALID");
  expect(r.error?.details).toEqual({ issues: [`Docs folder "docs" does not exist.`] });
});

test("update fails as SKILL_INVALID when the installed package declares a docs path holding NUL", async () => {
  const m = await setUpAt(
    "1.0.0",
    TWO_SKILLS,
    {},
    {
      docs: true,
      afterInstall: async (dir, version) => {
        if (version !== "2.0.0") return;
        const manifest = await readJson(join(dir, "package.json"));
        const declared = { ...Object(manifest), agentcli: { skills: TWO_SKILLS, docs: "do\0cs" } };
        await writeFile(join(dir, "package.json"), JSON.stringify(declared));
      },
    },
  );
  m.release("2.0.0", TWO_SKILLS);

  const r = await runOn(m, ["update"]);
  expect(r.error?.code).toBe("SKILL_INVALID");
  expect(r.error?.details).toEqual({
    issues: [`Docs folder "do\0cs" is not a folder inside the package.`],
  });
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
