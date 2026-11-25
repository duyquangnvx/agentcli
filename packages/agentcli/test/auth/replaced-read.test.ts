import { lstat, mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import { openStore } from "../../src/auth/store.ts";
import { CliError } from "../../src/index.ts";
import { authDir, fakeClock, PROD, scratch } from "./fixture.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, lstat: vi.fn(fs.lstat) };
});

afterEach(() => {
  vi.mocked(lstat).mockRestore();
});

const busy = () => new CliError("TOKEN_STORE_BUSY", "The lock stayed held.");
const unreadable = () => new CliError("TOKEN_STORE_UNREADABLE", "The store cannot be read.");

test("a lock file another call replaces between every lstat and open fails a locked call TOKEN_STORE_BUSY", async () => {
  const dir = authDir(await scratch());
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "lock"), "{}");
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  let replacements = 0;
  vi.mocked(lstat).mockImplementation(async (path, options) => {
    const seen = await actual.lstat(path, { bigint: true });
    if (basename(String(path)) !== "lock" || options?.bigint !== true) {
      return actual.lstat(path, options);
    }
    replacements += 1;
    return Object.assign(seen, { ino: seen.ino + BigInt(replacements) });
  });
  const store = openStore(
    { dir, origin: PROD },
    { unreadable, busy },
    { clock: fakeClock().clock, signal: new AbortController().signal },
  );
  await expect(store.locked(async () => "taken")).rejects.toMatchObject({
    code: "TOKEN_STORE_BUSY",
  });
  expect(replacements).toBeGreaterThan(1);
});
