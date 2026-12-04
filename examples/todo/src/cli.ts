import { createCli } from "@duyquangnvx/agentcli";
import { globalSetup } from "@duyquangnvx/agentcli/setup";

import { add } from "./commands/add.ts";
import { done } from "./commands/done.ts";
import { list } from "./commands/list.ts";
import { remove } from "./commands/remove.ts";
import { report } from "./commands/report.ts";
import { show } from "./commands/show.ts";

const { setup, update } = globalSetup();

export const cli = createCli({
  name: "todo",
  packageFrom: import.meta.url,
  commands: { add, list, show, done, remove, report, setup, update },
});
