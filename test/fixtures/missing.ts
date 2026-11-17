import { z } from "zod";
import { CliError, createCli, defineCommand, ExitCode } from "../../src/index.ts";

const show = defineCommand({
  description: "Show an item; none exists.",
  input: z.object({ id: z.number().int().describe("Item id") }),
  output: z.object({ id: z.number() }),
  positionals: ["id"],
  errors: { NOT_FOUND: { exit: "notFound", description: "No item has that id." } },
  examples: [{ input: { id: 1 } }],
  run({ id }) {
    throw new CliError("NOT_FOUND", `No item with id ${id}.`, { exitCode: ExitCode.notFound });
  },
});

await createCli({ name: "missing", version: "0.1.0", commands: { show } }).main();
