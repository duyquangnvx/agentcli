import { test } from "vitest";

const MODES_DENY_ACCESS = process.platform !== "win32" && process.getuid?.() !== 0;

// oxlint-disable-next-line vitest/no-disabled-tests -- file modes are POSIX-only: on Windows the profile's ACL guards the token store, as docs/reference/auth.md#the-token-store states.
export const testWithFileModes = test.skipIf(process.platform === "win32");

// oxlint-disable-next-line vitest/no-disabled-tests, vitest/valid-title -- file modes are POSIX-only: Node's chmod cannot deny access on Windows (https://nodejs.org/api/fs.html#file-modes), and they do not bind root; valid-title reads runIf's condition as a title.
export const testDenyingByMode = test.runIf(MODES_DENY_ACCESS);

// oxlint-disable-next-line vitest/no-disabled-tests -- the Contract's signal handling is POSIX-only, as docs/reference/contract.md#cancelling-a-call states.
export const testWithSignals = test.skipIf(process.platform === "win32");

// oxlint-disable-next-line vitest/no-disabled-tests -- checkConformance rejects win32, as docs/reference/testkit.md states.
export const testWithTestkit = test.skipIf(process.platform === "win32");
