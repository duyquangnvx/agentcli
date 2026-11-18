import { createCli } from "@duyquangnvx/agentcli";
import { add } from "./commands/add.ts";
import { done } from "./commands/done.ts";
import { list } from "./commands/list.ts";
import { remove } from "./commands/remove.ts";
import { show } from "./commands/show.ts";

export const cli = createCli({
  name: "todo",
  version: "0.1.0",
  commands: { add, list, show, done, remove },
});
