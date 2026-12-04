import { mkdir } from "node:fs/promises";

import { expect, test, vi } from "vitest";

import { openStore } from "../../src/auth/store.ts";
import { CliError } from "../../src/index.ts";
import { FileBusy } from "../../src/internal/atomic-file.ts";
import { authDir, fakeClock, prodStoreAt, scratch } from "./fixture.ts";

vi.mock("../../src/auth/files.ts", async (importOriginal) => {
  const files = await importOriginal<typeof import("../../src/auth/files.ts")>();
  const { FileBusy } = await import("../../src/internal/atomic-file.ts");
  return {
    ...files,
    isDamagedEntry: vi.fn(async (path: string) => {
      throw new FileBusy(`${path} stayed held for 5000 ms.`);
    }),
  };
});

const busy = () => new CliError("TOKEN_STORE_BUSY", "The store stayed busy.");
const unreadable = () => new CliError("TOKEN_STORE_UNREADABLE", "The store cannot be read.");

test("a lock entry that stays held while repair looks at it fails repair TOKEN_STORE_BUSY", async () => {
  const dir = authDir(await scratch());
  await mkdir(dir, { recursive: true });
  const store = openStore(
    prodStoreAt(dir),
    { unreadable, busy },
    { clock: fakeClock().clock, signal: new AbortController().signal, log: () => undefined },
  );
  const repaired = store.repair();
  await expect(repaired).rejects.toMatchObject({ code: "TOKEN_STORE_BUSY" });
  await expect(repaired).rejects.toHaveProperty("cause", expect.any(FileBusy));
});
