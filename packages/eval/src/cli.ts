import { fileURLToPath } from "node:url";
import { createCli } from "@duyquangnvx/agentcli";
import { run } from "./run.ts";

export const cli = createCli({
  name: "eval",
  packageDir: fileURLToPath(new URL("..", import.meta.url)),
  commands: { run },
});
