import { cp, readdir, readlink, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import {
  backupRootOf,
  earlierInstall,
  machine,
  OLD,
  readJson,
  runOn,
  skillFile,
  skillText,
  theirFolder,
} from "./machine.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename), cp: vi.fn(fs.cp) };
});

afterEach(() => {
  vi.mocked(rename).mockRestore();
  vi.mocked(cp).mockRestore();
});

const fsActual = (): Promise<typeof import("node:fs/promises")> =>
  vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

const denied = (syscall: string): Error =>
  Object.assign(new Error(`EACCES: permission denied, ${syscall}`), { code: "EACCES" });

const isBackupStaging = (path: string): boolean =>
  path.includes("skills-backup") && basename(path).startsWith(".tool-");

test("a backup that fails partway leaves nothing at the backup path, and a re-run adopts", async () => {
  const m = await machine();
  await earlierInstall(m);
  const actual = await fsActual();
  vi.mocked(cp).mockImplementation(async (from, to, options) => {
    await actual.cp(from, to, options);
    if (isBackupStaging(String(to))) throw denied("copyfile");
  });

  const r = await runOn(m, ["setup"]);
  expect(r.error?.code).toBe("WRITE_DENIED");
  expect(await readdir(backupRootOf(m))).toEqual([]);
  expect(await skillText(m.copyOf("tool"))).toBe(OLD);
  vi.mocked(cp).mockImplementation(actual.cp);

  expect((await runOn(m, ["setup"])).error).toBeUndefined();
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");
});

test("a Skill swapped in after the backup is left, and setup fails as SKILL_CONFLICT then and on a re-run", async () => {
  const m = await machine();
  await earlierInstall(m);
  const theirs = skillFile("other", "another CLI's Skill");
  const actual = await fsActual();
  vi.mocked(cp).mockImplementation(async (from, to, options) => {
    await actual.cp(from, to, options);
    if (isBackupStaging(String(to))) await writeFile(join(m.copyOf("tool"), "SKILL.md"), theirs);
  });

  const r = await runOn(m, ["setup"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: m.copyOf("tool") });
  expect(await skillText(m.copyOf("tool"))).toBe(theirs);
  vi.mocked(cp).mockImplementation(actual.cp);

  const again = await runOn(m, ["setup"]);
  expect(again.error?.code).toBe("SKILL_CONFLICT");
  expect(await skillText(m.copyOf("tool"))).toBe(theirs);
});

test.each([
  ["a link to the copy", null],
  ["a copy of the Skill", OLD],
])(
  "setup stopped after placing the adopted copy finishes the adoption on a re-run, the link path holding %s",
  async (_, linkFolder) => {
    const m = await machine();
    await earlierInstall(m);
    if (linkFolder !== null) {
      await rm(m.linkOf("tool"));
      await theirFolder(m.linkOf("tool"), linkFolder);
    }
    const actual = await fsActual();
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (String(to) === m.linkOf("tool") && basename(String(from)).startsWith(".tool-new-")) {
        throw denied("rename");
      }
      return actual.rename(from, to);
    });

    const r = await runOn(m, ["setup"]);
    expect(r.error?.code).toBe("WRITE_DENIED");
    expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");
    expect(await readJson(m.recordPath)).toMatchObject({
      skills: { tool: { links: [{ path: m.linkOf("tool") }] } },
    });
    vi.mocked(rename).mockImplementation(actual.rename);

    const again = await runOn(m, ["setup"]);
    expect(again.error).toBeUndefined();
    expect(await readlink(m.linkOf("tool"))).toBe(join("../../.agents/skills/tool"));
    expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.1.0");
  },
);
