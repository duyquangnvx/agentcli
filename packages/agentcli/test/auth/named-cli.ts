import { z } from "zod";

import { oauth, deviceGrant } from "../../src/auth/index.ts";
import { type Cli, createCli, defineCommand } from "../../src/index.ts";
import { PROD, SERVER_ENV, TOKEN_ENV } from "./fixture.ts";

export const STAGING = "https://id.staging.example.com";
export const SERVERS = { prod: PROD, staging: STAGING };
export type ServerName = keyof typeof SERVERS;

/** A CLI whose `SERVER_ENV` picks prod or staging, which `serverName` names, with one write, `change`. */
export const namedCli = (serverName: (env: { [SERVER_ENV]: ServerName }) => string): Cli => {
  const { login, logout, status, auth } = oauth({
    env: z.object({
      [SERVER_ENV]: z.enum(["prod", "staging"]).default("prod").describe("The server to call"),
    }),
    grant: (env) =>
      deviceGrant({
        clientId: "acme-cli",
        metadata: {
          tokenEndpoint: `${SERVERS[env[SERVER_ENV]]}/token`,
          deviceAuthorizationEndpoint: `${SERVERS[env[SERVER_ENV]]}/device`,
        },
      }),
    serverName,
    tokenEnv: TOKEN_ENV,
    tokenStore: "file",
  });
  return createCli({
    name: "acme",
    version: "1.0.0",
    commands: {
      auth: { login, logout, status },
      change: defineCommand({
        description: "Change something.",
        input: z.object({}),
        output: z.object({ planned: z.boolean() }),
        effect: "write",
        uses: { auth },
        plan: () => ({ planned: true }),
        apply: (planned) => planned,
      }),
    },
  });
};
