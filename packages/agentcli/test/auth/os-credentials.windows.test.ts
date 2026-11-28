import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, test } from "vitest";

import { CredentialStoreUnavailable } from "../../src/auth/credential-store.ts";
import { windowsCredentialManager } from "../../src/auth/os-credentials.ts";

const CRED_MAX_CREDENTIAL_BLOB_SIZE = 2560;
const SLOW_MS = 60_000;

describe.runIf(process.platform === "win32")("Windows Credential Manager, for real", () => {
  const store = windowsCredentialManager();
  const item = {
    service: `agentcli-test:${randomUUID()}`,
    account: "https_id.example.com/UCalice",
  };

  afterEach(async () => {
    await store.remove(item);
  });

  test(
    "writes, reads back, replaces and removes an item, byte for byte, and answers a missing one as such",
    async () => {
      expect(await store.read(item)).toBeNull();
      const secret = `rt-çà-日本-&"'\`$(x)%PATH%`;
      await store.write(item, secret);
      expect(await store.read(item)).toBe(secret);
      await store.write(item, "rt-2");
      expect(await store.read(item)).toBe("rt-2");
      expect(await store.remove(item)).toBe(true);
      expect(await store.read(item)).toBeNull();
      expect(await store.remove(item)).toBe(false);
    },
    SLOW_MS,
  );

  test(
    "keeps a secret of 2560 bytes and refuses a longer one as unavailable, naming the limit",
    async () => {
      const longest = "a".repeat(CRED_MAX_CREDENTIAL_BLOB_SIZE);
      await store.write(item, longest);
      expect(await store.read(item)).toBe(longest);
      const refused = store.write(item, `${longest}b`);
      await expect(refused).rejects.toBeInstanceOf(CredentialStoreUnavailable);
      await expect(refused).rejects.toThrow(String(CRED_MAX_CREDENTIAL_BLOB_SIZE));
    },
    SLOW_MS,
  );
});
