import { fileURLToPath } from "node:url";
import { createCli } from "@duyquangnvx/agentcli";
import { add } from "./commands/add.ts";
import { done } from "./commands/done.ts";
import { list } from "./commands/list.ts";
import { remove } from "./commands/remove.ts";
import { show } from "./commands/show.ts";

export const cli = createCli({
  name: "todo",
  packageDir: fileURLToPath(new URL(".", import.meta.url)),
  commands: { add, list, show, done, remove },
});
