import { appendFile } from "node:fs/promises";
import { join } from "node:path";

import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { oauth, rfc8628 } from "@duyquangnvx/agentcli/auth";
import { z } from "zod";

const SERVERS = { prod: "https://id.acme.example", staging: "https://id.staging.acme.example" };

const { login, logout, status, auth } = oauth({
  env: z.object({
    ACME_SERVER: z.enum(["prod", "staging"]).default("prod").describe("The server to call"),
  }),
  grant: ({ ACME_SERVER }) =>
    rfc8628({
      clientId: "acme-cli",
      metadata: {
        deviceAuthorizationEndpoint: `${SERVERS[ACME_SERVER]}/device`,
        tokenEndpoint: `${SERVERS[ACME_SERVER]}/token`,
      },
    }),
  serverName: ({ ACME_SERVER }) => ACME_SERVER,
  tokenEnv: "ACME_TOKEN",
});

const deploy = defineCommand({
  description: "Deploy a release of the app to the server.",
  input: z.object({ release: z.string().min(1).describe("The release to deploy, such as 1.0.0") }),
  output: z.object({ server: z.string(), release: z.string() }),
  env: z.object({ ACME_STATE_DIR: z.string().describe("The folder that records each deploy") }),
  positionals: ["release"],
  effect: "write",
  uses: { auth },
  plan: ({ release }, ctx) => ({ server: ctx.auth.env.ACME_SERVER, release }),
  apply: async (planned, ctx) => {
    await appendFile(join(ctx.env.ACME_STATE_DIR, `${planned.server}.log`), `${planned.release}\n`);
    return planned;
  },
});

export const cli = createCli({
  name: "acme",
  version: "0.1.0",
  commands: { auth: { login, logout, status }, deploy },
});
