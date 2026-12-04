import { expect, test } from "vitest";
import { z } from "zod";

import { type OAuthOptions, oauth, deviceGrant } from "../../src/auth/index.ts";
import { createCli, defineCommand } from "../../src/index.ts";
import { codesOf, contractCodes } from "../contract-codes.ts";

const ONLY_WITH_IDENTIFY: ReadonlySet<string> = new Set([
  "ACCOUNT_REQUIRED",
  "ACCOUNT_AMBIGUOUS",
  "ACCOUNT_NOT_FOUND",
  "ACCOUNT_WITH_TOKEN",
]);

const ONLY_WITH_A_VARIABLE: ReadonlySet<string> = new Set(["SERVER_REQUIRED", "SERVER_MISMATCH"]);

const cliWith = (
  identify: OAuthOptions<z.ZodObject, unknown, unknown>["identify"],
  env: z.ZodObject = z.object({ ACME_SERVER: z.string().optional().describe("Unused") }),
) => {
  const { login, logout, status, auth } = oauth({
    env,
    grant: () =>
      deviceGrant({
        clientId: "acme-cli",
        metadata: {
          tokenEndpoint: "https://id.example.com/token",
          deviceAuthorizationEndpoint: "https://id.example.com/device",
        },
      }),
    tokenEnv: "ACME_TOKEN",
    tokenStore: "file",
    identify,
  });
  const usesAuth = defineCommand({
    description: "Show the token.",
    input: z.object({}),
    uses: { auth },
    run: async (_input, ctx) => ctx.auth.token(),
  });
  return createCli({
    name: "acme",
    version: "1.0.0",
    commands: { login, logout, status, "uses-auth": usesAuth },
  });
};

const DECLARERS = [
  ["login", "login"],
  ["logout", "logout"],
  ["status", "status"],
  ["auth", "uses-auth"],
] as const;

test.each(DECLARERS)(
  "the kernel's contract gives %s with identify and a server variable exactly the codes and Exit Classes it declares",
  async (declarer, name) => {
    const cli = cliWith(async () => ({ key: "k", label: "K" }));
    const command = cli.schema().commands.find((each) => each.command === name);

    expect((await contractCodes()).get(declarer)).toEqual(codesOf(command?.errors));
  },
);

test.each(DECLARERS)(
  "without identify, %s declares the contract's codes but those only identify adds",
  async (declarer, name) => {
    const command = cliWith(undefined)
      .schema()
      .commands.find((each) => each.command === name);
    const contract = (await contractCodes()).get(declarer) ?? new Map<string, number>();

    expect(codesOf(command?.errors)).toEqual(
      new Map([...contract].filter(([code]) => !ONLY_WITH_IDENTIFY.has(code))),
    );
  },
);

test.each(DECLARERS)(
  "without a server variable, %s declares the contract's codes but those only a variable adds",
  async (declarer, name) => {
    const command = cliWith(async () => ({ key: "k", label: "K" }), z.object({}))
      .schema()
      .commands.find((each) => each.command === name);
    const contract = (await contractCodes()).get(declarer) ?? new Map<string, number>();

    expect(codesOf(command?.errors)).toEqual(
      new Map([...contract].filter(([code]) => !ONLY_WITH_A_VARIABLE.has(code))),
    );
  },
);
