import http from "node:http";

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

// oxlint-disable-next-line vitest/no-disabled-tests -- /dev/null exists only on POSIX; Windows names its null device NUL.
export const testWithDevNull = test.skipIf(process.platform === "win32");

const HAS_PROXY_FROM_ENV = "setGlobalProxyFromEnv" in http;

// oxlint-disable-next-line vitest/no-disabled-tests, vitest/valid-title -- Node before 24.14 has no http.setGlobalProxyFromEnv, which honouring HTTPS_PROXY rests on; valid-title reads runIf's condition as a title.
export const testWithProxyFromEnv = test.runIf(HAS_PROXY_FROM_ENV);
