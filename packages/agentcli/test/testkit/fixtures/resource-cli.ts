import { z } from "zod";

import { createCli, defineCommand, defineResource } from "../../../src/index.ts";

const session = defineResource({
  errors: { AUTH_REQUIRED: { exit: "permission", description: "Sign in first." } },
  create: (ctx) => {
    throw ctx.fail("AUTH_REQUIRED", "No session.");
  },
});

const cli = createCli({
  name: "fixture",
  version: "1.0.0",
  commands: {
    whoami: defineCommand({
      description: "Name the signed-in user.",
      input: z.object({}),
      output: z.string(),
      uses: { session },
      run: () => "nobody",
    }),
  },
});

await cli.main();
