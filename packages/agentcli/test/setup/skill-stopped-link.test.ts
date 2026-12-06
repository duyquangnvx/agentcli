import { lstat, rename, symlink } from "node:fs/promises";

import { afterEach, expect, test, vi } from "vitest";

import { machine, runOn, SETUP_FILE_WORK_TEST_MS, skillText } from "./machine.ts";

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

    const r = await runOn(m, ["setup"]);
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ skills: { overwritten: [] } });
    expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.1.0");
  },
);

test("setup stopped as it replaces a link-folder copy with a link finishes the sync on a re-run", async () => {
  const m = await machine();
  failSymlinks();
  expect((await runOn(m, ["setup"])).error).toBeUndefined();
  vi.mocked(symlink).mockRestore();
  const actual = await fsActual();
  let stopped = false;
  vi.mocked(rename).mockImplementation(async (from, to) => {
    stopped ||= String(from) === m.linkOf("tool");
    if (stopped) throw denied("rename");
    return actual.rename(from, to);
  });
  expect((await runOn(m, ["setup"])).error?.code).toBe("WRITE_DENIED");
  vi.mocked(rename).mockImplementation(actual.rename);
  expect(stopped).toBe(true);

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { overwritten: [] } });
  expect((await lstat(m.linkOf("tool"))).isSymbolicLink()).toBe(true);
});
