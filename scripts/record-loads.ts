import { writeFileSync } from "node:fs";
import { registerHooks } from "node:module";

const target = process.env["RECORD_LOADS_TO"];
if (target === undefined)
  throw new Error("record-loads: expected RECORD_LOADS_TO to name the file to write");

const loaded: string[] = [];

registerHooks({
  load(url, context, nextLoad) {
    loaded.push(url);
    return nextLoad(url, context);
  },
});

process.on("exit", () => {
  writeFileSync(target, JSON.stringify(loaded));
});
