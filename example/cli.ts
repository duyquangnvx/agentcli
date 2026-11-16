import { createCli } from "../src/index.ts";
import { add } from "./commands/add.ts";
import { done } from "./commands/done.ts";
import { list } from "./commands/list.ts";
import { remove } from "./commands/remove.ts";

export const cli = createCli({
  name: "todo",
  version: "0.1.0",
  description: "A file-backed todo list",
  commands: { add, list, done, remove },
});
