import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import * as fc from "fast-check";
import { expect, test } from "vitest";
import { z } from "zod";

import type { Account } from "../../src/auth/index.ts";
import { accountFolder } from "../../src/auth/store-names.ts";
import { createCli, type RunResult, defineCommand } from "../../src/index.ts";
import { acmeAuth } from "./accounts-fixture.ts";
import {
  authDir,
  fakeClock,
  PROD,
  PROD_ENDPOINTS,
  SERVER_ENV,
  scratch,
  TOKEN_ENV,
} from "./fixture.ts";

const RUNS = 100;
const TIMEOUT_MS = 120_000;

const { auth, login, logout, status } = acmeAuth;

const ActingAs = z.object({ account: z.string().optional() });

const cli = createCli({
  name: "acme",
  version: "1.0.0",
  commands: {
    auth: { login, logout, status },
    read: defineCommand({
      description: "Read as the Account auth acts as.",
      input: z.object({}),
      output: ActingAs,
      uses: { auth },
      run: (_input, ctx) => ({ account: ctx.auth.account?.key }),
    }),
    write: defineCommand({
      description: "Change data as the Account auth acts as.",
      input: z.object({}),
      output: ActingAs,
      effect: "write",
      uses: { auth },
      plan: (_input, ctx) => ({ account: ctx.auth.account?.key }),
      apply: (planned) => planned,
    }),
  },
});

const name = fc.stringMatching(/^[aAbB]{1,2}$/);

const flippedCase = (text: string): string =>
  text.replaceAll(/[a-z]/giu, (char) =>
    char === char.toLowerCase() ? char.toUpperCase() : char.toLowerCase(),
  );

const stored = fc.uniqueArray(fc.record({ key: name, label: fc.oneof(name, fc.constant("")) }), {
  selector: ({ key }) => key,
  maxLength: 3,
});

const namesOf = (accounts: readonly Account[]): string[] => [
  ...accounts.map(({ key }) => key),
  ...accounts.flatMap(({ label }) => (label === "" ? [] : [flippedCase(label)])),
];

const TOKEN_SOURCES = ["none", "environment", "env-file", "env-file-ignored"] as const;
type TokenSource = (typeof TOKEN_SOURCES)[number];

const call = stored.chain((accounts) =>
  fc.record({
    accounts: fc.constant(accounts),
    damaged: fc.boolean(),
    named: fc.oneof(
      fc.constant(undefined),
      name,
      ...(accounts.length === 0 ? [] : [fc.constantFrom(...namesOf(accounts))]),
    ),
    source: fc.constantFrom(...TOKEN_SOURCES),
  }),
);

const OTHER_SERVER = "https://other.example.com";
const ENV_TOKEN = "env-token";

const surroundings = async (
  home: string,
  source: TokenSource,
): Promise<{ env: Record<string, string>; envFile?: string }> => {
  const env = { XDG_CONFIG_HOME: home };
  switch (source) {
    case "none":
      return { env };
    case "environment":
      return { env: { ...env, [TOKEN_ENV]: ENV_TOKEN } };
    case "env-file":
    case "env-file-ignored": {
      const envFile = join(home, ".env");
      const picked = source === "env-file" ? "" : `${SERVER_ENV}=${OTHER_SERVER}\n`;
      await writeFile(envFile, `${picked}${TOKEN_ENV}=${ENV_TOKEN}\n`);
      return {
        env: source === "env-file" ? env : { ...env, [SERVER_ENV]: PROD },
        envFile,
      };
    }
  }
};

const DAMAGED_FOLDER = "damaged";
const plant = async (
  home: string,
  accounts: readonly Account[],
  damaged: boolean,
): Promise<void> => {
  if (damaged) {
    await mkdir(join(authDir(home), DAMAGED_FOLDER), { recursive: true });
    await writeFile(join(authDir(home), DAMAGED_FOLDER, "tokens.json"), "{");
  }
  for (const [i, account] of accounts.entries()) {
    const dir = join(authDir(home), accountFolder(account.key));
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "tokens.json"),
      JSON.stringify({
        server: PROD,
        id: `set-${i}`,
        accessToken: `access-${i}`,
        afterRejection: false,
        data: PROD_ENDPOINTS,
        account,
      }),
    );
  }
};

interface Acted {
  readonly account?: string | undefined;
  readonly code?: string | undefined;
}

const actedOf = (r: RunResult): Acted =>
  r.error === undefined ? { account: ActingAs.parse(r.data).account } : { code: r.error.code };

const StatusOut = z.union([
  z.object({ source: z.literal("env"), variable: z.string() }),
  z.object({
    source: z.literal("store"),
    signedIn: z.boolean(),
    server: z.string(),
    accounts: z.array(z.object({ key: z.string(), label: z.string() })),
  }),
]);

test(
  "for any stored Token Sets, Token Variable and --account, auth, status and logout agree on the Account the call acts on",
  async () => {
    await fc.assert(
      fc.asyncProperty(call, async ({ accounts, damaged, named, source }) => {
        const home = await scratch();
        await plant(home, accounts, damaged);
        const run = async (argv: readonly string[], from: TokenSource = source) =>
          cli.run(argv, { ...(await surroundings(home, from)), clock: fakeClock().clock });
        const flag = named === undefined ? [] : ["--account", named];
        const read = actedOf(await run(["read", ...flag]));
        const write = actedOf(await run(["write", "--server", PROD, ...flag, "--dry-run"]));
        const status = await run(["auth", "status"]);
        const signedOut = actedOf(await run(["auth", "logout", ...flag, "--dry-run"]));
        const listed = accounts.map(({ key }) => key).toSorted();

        expect(signedOut).toEqual(
          actedOf(await run(["auth", "logout", ...flag, "--dry-run"], "none")),
        );
        if (source === "environment" || source === "env-file") {
          expect(StatusOut.parse(status.data)).toEqual({ source: "env", variable: TOKEN_ENV });
          const acted =
            named === undefined ? { account: undefined } : { code: "ACCOUNT_WITH_TOKEN" };
          expect([read, write]).toEqual([acted, acted]);
          return;
        }
        if (damaged) {
          const unreadable = { code: "TOKEN_STORE_UNREADABLE" };
          expect([read, write, { code: status.error?.code }]).toEqual([
            unreadable,
            unreadable,
            unreadable,
          ]);
          expect(signedOut).toEqual(named === undefined ? unreadable : { account: named });
          return;
        }
        const shown = StatusOut.parse(status.data);
        expect(shown).toEqual({
          source: "store",
          signedIn: accounts.length > 0,
          server: PROD,
          accounts: expect.any(Array),
        });
        expect("accounts" in shown && shown.accounts.map(({ key }) => key)).toEqual(listed);
        for (const acted of [read, write]) {
          if (acted.account !== undefined) expect(listed).toContain(acted.account);
          if (accounts.length === 0) expect(acted).toEqual({ code: "AUTH_REQUIRED" });
        }
        if (named === undefined) {
          expect(write.code ?? "").toMatch(/^(ACCOUNT_REQUIRED|AUTH_REQUIRED)$/);
          expect(signedOut).toEqual({ code: "ACCOUNT_REQUIRED" });
          if (accounts.length === 1) expect(read).toEqual({ account: listed[0] });
          return;
        }
        expect(read).toEqual(write);
        if (write.code === "ACCOUNT_NOT_FOUND" || write.code === "AUTH_REQUIRED") {
          expect(signedOut).toEqual({ account: named });
        } else {
          expect(signedOut).toEqual(write);
        }
      }),
      { numRuns: RUNS },
    );
  },
  TIMEOUT_MS,
);
