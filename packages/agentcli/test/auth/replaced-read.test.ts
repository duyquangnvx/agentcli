import { lstat, mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import { openStore } from "../../src/auth/store.ts";
import { CliError } from "../../src/index.ts";
import { authDir, fakeClock, prodStoreAt, scratch } from "./fixture.ts";
import { setUp } from "./stored.ts";

const SHORT_LIFETIME_HALF_MS = 16_000;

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
  await writeFile(join(dir, "lock.json"), "{}");
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  let replacements = 0;
  vi.mocked(lstat).mockImplementation(async (path, options) => {
    const seen = await actual.lstat(path, { bigint: true });
    if (basename(String(path)) !== "lock.json" || options?.bigint !== true) {
      return actual.lstat(path, options);
    }
    replacements += 1;
    return Object.assign(seen, { ino: seen.ino + BigInt(replacements) });
  });
  const store = openStore(
    prodStoreAt(dir),
    { unreadable, busy },
    { clock: fakeClock().clock, signal: new AbortController().signal, log: () => undefined },
  );
  await expect(store.locked(async () => "taken")).rejects.toMatchObject({
    code: "TOKEN_STORE_BUSY",
  });
  expect(replacements).toBeGreaterThan(1);
});

test.each(["auth login --dry-run", "auth logout --dry-run", "auth status"])(
  "%s while another call refreshes before each of its reads fails TOKEN_STORE_BUSY, not TOKEN_STORE_UNREADABLE",
  async (call) => {
    const setup = await setUp(10_000, { tokenExpiresIn: 30 });
    const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    let refreshing = false;
    let refreshes = 0;
    vi.mocked(lstat).mockImplementation(async (path, options) => {
      const seen = await actual.lstat(path, options);
      if (refreshing || basename(String(path)) !== "tokens.json" || options?.bigint !== true) {
        return seen;
      }
      refreshing = true;
      try {
        setup.time.pass(SHORT_LIFETIME_HALF_MS);
        expect((await setup.run(["token"])).exitCode).toBe(0);
        refreshes += 1;
      } finally {
        refreshing = false;
      }
      return seen;
    });
    const r = await setup.run(call.split(" "));
    expect([r.exitCode, r.error?.code]).toEqual([4, "TOKEN_STORE_BUSY"]);
    expect(refreshes).toBeGreaterThan(1);
    expect(setup.provider.refreshes()).toHaveLength(refreshes);
  },
);
