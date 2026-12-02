import { fileURLToPath } from "node:url";

import { createCli } from "@duyquangnvx/agentcli";
import { globalSetup } from "@duyquangnvx/agentcli/setup";

import { apiGet } from "./commands/api-get.ts";
import { patch, post, put, remove } from "./commands/api-send.ts";
import { issueList } from "./commands/issue-list.ts";
import { whoami } from "./commands/whoami.ts";
import { login, logout, status } from "./github.ts";

const { setup, update } = globalSetup();

export const cli = createCli({
  name: "gh-agent",
  packageDir: fileURLToPath(new URL("..", import.meta.url)),
  commands: {
    auth: { login, logout, status },
    api: { get: apiGet, post, patch, put, delete: remove },
    issue: { list: issueList },
    whoami,
    setup,
    update,
  },
});
