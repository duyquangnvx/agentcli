import { rename, symlink } from "node:fs/promises";

import { afterEach, expect, test, vi } from "vitest";

import {
  earlierInstall,
  isGone,
  type Machine,
  machine,
  readJson,
  runOn,
  SETUP_FILE_WORK_TEST_MS,
  skillText,
} from "./machine.ts";

vi.setConfig({ testTimeout: SETUP_FILE_WORK_TEST_MS });

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, symlink: vi.fn(fs.symlink), rename: vi.fn(fs.rename) };
});

afterEach(() => {
  vi.mocked(symlink).mockRestore();
  vi.mocked(rename).mockRestore();
});

const fsActual = (): Promise<typeof import("node:fs/promises")> =>
  vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

const denied = (syscall: string): Error =>
  Object.assign(new Error(`EACCES: permission denied, ${syscall}`), { code: "EACCES" });

const stopAfterPlacingLink = async (m: Machine): Promise<void> => {
  const actual = await fsActual();
  let placed = false;
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (placed) throw denied("rename");
    await actual.rename(from, to);
    placed = String(to) === m.linkOf("tool");
  });
  expect((await runOn(m, ["setup"])).error?.code).toBe("WRITE_DENIED");
  vi.mocked(rename).mockImplementation(actual.rename);
  expect(placed).toBe(true);
};

const failSymlinks = (): void => {
  vi.mocked(symlink).mockRejectedValue(
    Object.assign(new Error("EPERM: operation not permitted, symlink"), { code: "EPERM" }),
  );
};

test.each([
  ["a link", false],
  ["a link-folder copy", true],
])(
  "setup stopped right after placing a new Skill's link as %s finishes the sync on a re-run",
  async (_, noSymlinks) => {
    const m = await machine();
    if (noSymlinks) failSymlinks();
    await stopAfterPlacingLink(m);

    const r = await runOn(m, ["setup"]);
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ skills: { overwritten: [] } });
    expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.1.0");
  },
);

test.each([
  ["a link", false],
  ["a link-folder copy", true],
])(
  "setup removes the link as %s a stopped run placed for a Skill the next version drops",
  async (_, noSymlinks) => {
    const m = await machine();
    if (noSymlinks) failSymlinks();
    await stopAfterPlacingLink(m);
    m.release("1.2.0", []);

    const r = await runOn(m, ["setup"]);
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ skills: { remove: [{ name: "tool" }], kept: [] } });
    expect(await isGone(m.linkOf("tool"))).toBe(true);
    expect(await readJson(m.recordPath)).toMatchObject({ skills: {} });
  },
);

test("setup stopped right after placing an adopted Skill's link-folder copy finishes the adoption on a re-run", async () => {
  const m = await machine();
  await earlierInstall(m);
  failSymlinks();
  await stopAfterPlacingLink(m);

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.1.0");
  expect(await readJson(m.recordPath)).not.toHaveProperty(["skills", "tool", "backup"]);
});
