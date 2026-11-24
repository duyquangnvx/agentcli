import { fileURLToPath } from "node:url";

import { createCli } from "@duyquangnvx/agentcli";

import { probe } from "./probe.ts";
import { run } from "./run.ts";

export const cli = createCli({
  name: "agentcli-eval",
  packageDir: fileURLToPath(new URL("..", import.meta.url)),
  commands: { run, probe },
});
