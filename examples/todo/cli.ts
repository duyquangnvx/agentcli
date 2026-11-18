import { createCli } from "@duyquangnvx/agentcli";
import { list } from "./commands/list.ts";
import { show } from "./commands/show.ts";

export const cli = createCli({ name: "todo", version: "0.1.0", commands: { list, show } });
