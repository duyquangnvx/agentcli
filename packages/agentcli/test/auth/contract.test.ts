import { expect, test } from "vitest";
import { z } from "zod";

import { oauth, rfc8628 } from "../../src/auth/index.ts";
import { createCli, defineCommand } from "../../src/index.ts";
import { codesOf, contractCodes } from "../contract-codes.ts";

const { login, logout, status, auth } = oauth({
  env: z.object({}),
  grant: () =>
    rfc8628({
      clientId: "acme-cli",
      metadata: {
        tokenEndpoint: "https://id.example.com/token",
        deviceAuthorizationEndpoint: "https://id.example.com/device",
      },
    }),
  tokenEnv: "ACME_TOKEN",
});
const usesAuth = defineCommand({
  description: "Show the token.",
  input: z.object({}),
  uses: { auth },
  run: async (_input, ctx) => ctx.auth.token(),
});
const cli = createCli({
  name: "acme",
  version: "1.0.0",
  commands: { login, logout, status, "uses-auth": usesAuth },
});

test.each([
  ["login", "login"],
  ["logout", "logout"],
  ["status", "status"],
  ["auth", "uses-auth"],
])(
  "the kernel's contract gives %s exactly the codes and Exit Classes it declares",
  async (declarer, name) => {
    const command = cli.schema().commands.find((each) => each.command === name);

    expect((await contractCodes()).get(declarer)).toEqual(codesOf(command?.errors));
  },
);
