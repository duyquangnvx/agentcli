import { z } from "zod";

import { oauth, loopbackGrant } from "../../src/auth/index.ts";
import { createCli } from "../../src/index.ts";

const { login, logout, status } = oauth({
  env: z.object({
    ACME_PROVIDER: z.string().describe("The fake provider's origin, on 127.0.0.1"),
    ACME_DISCOVER: z
      .literal("1")
      .optional()
      .describe("Set to discover the endpoints with the provider's origin as the issuer"),
  }),
  grant: (env) =>
    loopbackGrant({
      clientId: "acme-desktop",
      metadata:
        env.ACME_DISCOVER === undefined
          ? {
              authorizationEndpoint: `${env.ACME_PROVIDER}/authorize`,
              tokenEndpoint: `${env.ACME_PROVIDER}/token`,
            }
          : { issuer: env.ACME_PROVIDER },
    }),
  tokenEnv: "ACME_TOKEN",
  tokenStore: "file",
});

await createCli({
  name: "acme",
  version: "1.0.0",
  commands: { auth: { login, logout, status } },
}).main();
