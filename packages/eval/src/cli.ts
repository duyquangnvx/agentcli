import { createCli } from "@duyquangnvx/agentcli";

import { probe } from "./probe.ts";
import { run } from "./run.ts";

export const cli = createCli({
  name: "agentcli-eval",
  packageFrom: import.meta.url,
  commands: { run, probe },
});
