import { defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

import { github } from "../github.ts";

const User = z.object({
  login: z.string().describe("The GitHub username"),
  id: z.number().describe("The account's numeric id"),
  name: z.string().nullable().describe("The display name, null when the account has none"),
});

export const whoami = defineCommand({
  description: "Show the GitHub account gh-agent is signed in as.",
  input: z.object({}),
  output: User,
  uses: { github },
  run: (_input, ctx) => ctx.github.request({ method: "GET", path: "/user", output: User }),
});
