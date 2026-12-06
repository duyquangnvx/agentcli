import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import {
  isGone,
  type Machine,
  machine,
  readJson,
  runOn,
  SETUP_FILE_WORK_TEST_MS,
  SKILL,
  setUpAt,
  skillText,
} from "./machine.ts";

vi.setConfig({ testTimeout: SETUP_FILE_WORK_TEST_MS });

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

afterEach(() => {
  vi.mocked(rename).mockRestore();
});

const fsActual = (): Promise<typeof import("node:fs/promises")> =>
  vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

const denied = (syscall: string): Error =>
  Object.assign(new Error(`EACCES: permission denied, ${syscall}`), { code: "EACCES" });

const stopAfterPlacingCopy = async (m: Machine, argv: readonly string[]): Promise<void> => {
  const actual = await fsActual();
  let placed = false;
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (placed) throw denied("rename");
    await actual.rename(from, to);
    placed = String(to) === m.copyOf("tool");
  });
  expect((await runOn(m, argv)).error?.code).toBe("WRITE_DENIED");
  vi.mocked(rename).mockImplementation(actual.rename);
  expect(placed).toBe(true);
};

test("setup removes a new Skill's copy a stopped run placed but did not record, once the next version drops the Skill", async () => {
  const m = await machine();
  await stopAfterPlacingCopy(m, ["setup"]);
  m.release("1.2.0", []);

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { remove: [{ name: "tool" }], kept: [] } });
  expect(await isGone(m.copyOf("tool"))).toBe(true);
  expect(await readJson(m.recordPath)).toMatchObject({ skills: {} });
});

test("setup stopped right after placing a recorded Skill's new copy replaces it on a re-run without listing it overwritten", async () => {
  const m = await setUpAt("1.1.0", [SKILL]);
  m.release("1.2.0", [SKILL]);
  await stopAfterPlacingCopy(m, ["setup"]);

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { replace: [{ name: "tool" }], overwritten: [] } });
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.2.0");
});

test("a copy changed by hand after a stop between placing and recording it is kept once the next version drops the Skill", async () => {
  const m = await setUpAt("1.1.0", [SKILL]);
  m.release("1.2.0", [SKILL]);
  await stopAfterPlacingCopy(m, ["setup"]);
  await writeFile(join(m.copyOf("tool"), "notes.md"), "mine");
  m.release("1.3.0", []);

  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { kept: [m.copyOf("tool")] } });
  expect(await readFile(join(m.copyOf("tool"), "notes.md"), "utf8")).toBe("mine");
});
