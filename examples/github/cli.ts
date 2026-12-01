import { fileURLToPath } from "node:url";

import { createCli } from "@duyquangnvx/agentcli";
import { globalSetup } from "@duyquangnvx/agentcli/setup";

import { apiGet } from "./commands/api-get.ts";
import { whoami } from "./commands/whoami.ts";
import { login, logout, status } from "./github.ts";

const { setup, update } = globalSetup();

export const cli = createCli({
  name: "gh-agent",
  packageDir: fileURLToPath(new URL(".", import.meta.url)),
  commands: { api: { get: apiGet }, auth: { login, logout, status }, whoami, setup, update },
});
