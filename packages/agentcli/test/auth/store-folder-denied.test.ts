import { mkdir } from "node:fs/promises";

import { afterEach, expect, test, vi } from "vitest";

import { authDir } from "./fixture.ts";
import { setUp } from "./login-fixture.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, mkdir: vi.fn(fs.mkdir) };
});

afterEach(() => {
  vi.mocked(mkdir).mockRestore();
});

test.each(["EACCES", "EPERM", "EBUSY"])(
  "login fails TOKEN_STORE_UNAVAILABLE naming the store folder when mkdir refuses it with %s, on every platform",
  async (code) => {
    const { home, provider, run } = await setUp();
    vi.mocked(mkdir).mockRejectedValue(
      Object.assign(new Error(`${code}: operation refused, mkdir`), { code }),
    );
    const r = await run();
    expect([r.exitCode, r.error?.code]).toEqual([1, "TOKEN_STORE_UNAVAILABLE"]);
    expect(r.error?.message).toContain(authDir(home));
    expect(r.error?.message).toContain(code);
    expect(r.error?.hint).toContain("XDG_CONFIG_HOME");
    expect(provider.requests).toEqual([]);
  },
);
