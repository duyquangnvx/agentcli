import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { expect, test, vi } from "vitest";

import { FileBusy } from "../../src/internal/atomic-file.ts";
import { authDir, CLI_NAME, prodStore, scratch } from "./fixture.ts";

vi.mock("../../src/auth/store-files.ts", async (importOriginal) => {
  const files = await importOriginal<typeof import("../../src/auth/store-files.ts")>();
  const { FileBusy } = await import("../../src/internal/atomic-file.ts");
  return {
    ...files,
    isDamagedEntry: vi.fn(async (path: string) => {
      throw new FileBusy(`${path} stayed held for 5000 ms.`);
    }),
  };
});

test("a lock entry that stays held while repair looks at it fails repair TOKEN_STORE_BUSY", async () => {
  const home = await scratch();
  await mkdir(authDir(home), { recursive: true });
  const repaired = prodStore(join(home, CLI_NAME)).repair();
  await expect(repaired).rejects.toMatchObject({ code: "TOKEN_STORE_BUSY" });
  await expect(repaired).rejects.toHaveProperty("cause", expect.any(FileBusy));
});
