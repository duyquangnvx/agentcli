import { pathToFileURL } from "node:url";
import { createCli } from "../src/index.js";
import { add } from "./commands/add.js";
import { done } from "./commands/done.js";
import { list } from "./commands/list.js";
import { remove } from "./commands/remove.js";

export const cli = createCli({
  name: "todo",
  version: "0.1.0",
  description: "A file-backed todo list",
  commands: { add, list, done, remove },
});

if (import.meta.url === pathToFileURL(process.argv[1]).href) await cli.main();
