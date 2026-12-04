import { z } from "zod";

import { oauth, loopbackGrant } from "../../src/auth/index.ts";
import { createCli } from "../../src/index.ts";

const { login, logout, status } = oauth({
  env: z.object({
    ACME_PROVIDER: z.string().describe("The fake provider's origin, on 127.0.0.1"),
  }),
  grant: (env) =>
    loopbackGrant({
      clientId: "acme-desktop",
      metadata: {
        authorizationEndpoint: `${env.ACME_PROVIDER}/authorize`,
        tokenEndpoint: `${env.ACME_PROVIDER}/token`,
      },
    }),
  tokenEnv: "ACME_TOKEN",
  tokenStore: "file",
});

await createCli({
  name: "acme",
  version: "1.0.0",
  commands: { auth: { login, logout, status } },
}).main();
