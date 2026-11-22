import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { expect, test } from "vitest";
import { z } from "zod";
import { oauth } from "../src/index.ts";

const CONTRACT = fileURLToPath(new URL("../../agentcli/docs/contract.md", import.meta.url));

test("the kernel's docs/contract.md names every Error Code login, logout, status and the auth Resource declare", async () => {
  const contract = await readFile(CONTRACT, "utf8");
  const { login, logout, status, auth } = oauth({
    clientId: "acme-cli",
    metadata: {
      tokenEndpoint: "https://id.example.com/token",
      deviceAuthorizationEndpoint: "https://id.example.com/device",
    },
    tokenEnv: "ACME_TOKEN",
  });
  const whoami = defineCommand({
    description: "Show the token.",
    input: z.object({}),
    uses: { auth },
    run: async (_input, ctx) => ctx.auth.token(),
  });
  const cli = createCli({
    name: "acme",
    version: "1.0.0",
    commands: { login, logout, status, whoami },
  });

  const codes = cli.schema().commands.flatMap((command) => Object.keys(command.errors ?? {}));
  const missing = [...new Set(codes)].filter((code) => !contract.includes(`\`${code}\``));

  expect(codes).toContain("LOGIN_DENIED");
  expect(missing).toEqual([]);
});
