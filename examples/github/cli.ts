import { fileURLToPath } from "node:url";
import { createCli } from "@duyquangnvx/agentcli";
import { whoami } from "./commands/whoami.ts";
import { login, logout, status } from "./github.ts";

export const cli = createCli({
  name: "gh-agent",
  packageDir: fileURLToPath(new URL(".", import.meta.url)),
  commands: { auth: { login, logout, status }, whoami },
});
