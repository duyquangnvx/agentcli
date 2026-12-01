import { fileURLToPath } from "node:url";

import { createCli } from "@duyquangnvx/agentcli";
import { globalSetup } from "@duyquangnvx/agentcli/setup";

import { patch, post, put, remove } from "./commands/api-send.ts";
import { whoami } from "./commands/whoami.ts";
import { login, logout, status } from "./github.ts";

const { setup, update } = globalSetup();

export const cli = createCli({
  name: "gh-agent",
  packageDir: fileURLToPath(new URL(".", import.meta.url)),
  commands: {
    auth: { login, logout, status },
    api: { post, patch, put, delete: remove },
    whoami,
    setup,
    update,
  },
});
