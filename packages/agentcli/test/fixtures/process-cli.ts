import { z } from "zod";
import { createCli, defineCommand, defineResource } from "../../src/index.ts";

// Large enough to fill a pipe's buffer, so a write that has to wait shows up in the order.
const BIG = 200_000;
const FOREVER_MS = 60_000;

const conn = defineResource({
  create: () => "conn",
  dispose: (_conn, { log }) => log("disposed"),
});

const cli = createCli({
  name: "fixture",
  version: "1.0.0",
  commands: {
    list: defineCommand({
      description: "List many items.",
      input: z.object({}),
      output: z.array(z.string()),
      list: { limit: 2 },
      examples: [{ input: {} }],
      run: (_input, ctx) => {
        ctx.log(`fetching ${"-".repeat(BIG)}`);
        return ctx.page(["a".repeat(BIG), "b"], "c2");
      },
    }),
    show: defineCommand({
      description: "Show an item that does not exist.",
      input: z.object({}),
      errors: { NOT_FOUND: { exit: "notFound", description: "No such item." } },
      examples: [{ input: {} }],
      run: (_input, ctx) => {
        throw ctx.fail("NOT_FOUND", "No such item.");
      },
    }),
    wait: defineCommand({
      description: "Wait, ignoring the signal.",
      input: z.object({}),
      uses: { conn },
      examples: [{ input: {} }],
      run: (_input, ctx) => {
        ctx.signal.addEventListener("abort", () => ctx.log("aborted"));
        ctx.log("ready");
        return new Promise((resolve) => setTimeout(resolve, FOREVER_MS));
      },
    }),
  },
});

await cli.main();
