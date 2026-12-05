import { z } from "zod";

import {
  ConfigDirEnv,
  configDir,
  createCli,
  defineCommand,
  defineResource,
} from "../../src/index.ts";

// Large enough to fill a pipe's buffer, so a write that has to wait shows up in the order.
const BIG = 200_000;
const FOREVER_MS = 60_000;
const FLOOD = 2_000_000;
const TICK_MS = 1000;

const conn = defineResource({
  create: () => "conn",
  dispose: (_conn, { log }) => log("disposed"),
});

// Holds the process open as a leaked socket or timer would, and never finishes.
const leaky = defineResource({
  create: () => "leaky",
  dispose: () =>
    new Promise<void>(() => {
      setInterval(() => undefined, TICK_MS);
    }),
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
    flood: defineCommand({
      description: "Log more than a pipe holds, then return data.",
      input: z.object({}),
      examples: [{ input: {} }],
      run: (_input, ctx) => {
        ctx.log("-".repeat(FLOOD));
        return "done";
      },
    }),
    spill: defineCommand({
      description: "Return more data than a pipe holds.",
      input: z.object({}),
      examples: [{ input: {} }],
      run: () => "-".repeat(FLOOD),
    }),
    linger: defineCommand({
      description: "Return data, with a resource whose dispose never ends.",
      input: z.object({}),
      uses: { leaky },
      examples: [{ input: {} }],
      run: () => "done",
    }),
    echo: defineCommand({
      description: "Echo the input.",
      input: z.object({ text: z.string().describe("Text to echo") }),
      examples: [{ input: { text: "hi" } }],
      run: (input) => input.text,
    }),
    pending: defineCommand({
      description: "A job that never finishes.",
      input: z.object({}),
      output: z.object({ state: z.string() }),
      job: { done: (status) => status.state === "done" },
      uses: { conn },
      examples: [{ input: {} }],
      run: (_input, ctx) => {
        ctx.log("checked");
        return { state: "running" };
      },
    }),
    "config-dir": defineCommand({
      description: "Show the config folder.",
      input: z.object({}),
      env: ConfigDirEnv,
      examples: [{ input: {} }],
      run: (_input, ctx) => configDir(ctx.cli, ctx.env),
    }),
    "ready-env": defineCommand({
      description: "Log whether AGENTCLI_READY_SOCKET is set, then wait.",
      input: z.object({}),
      examples: [{ input: {} }],
      run: (_input, ctx) => {
        ctx.log(`AGENTCLI_READY_SOCKET is ${process.env.AGENTCLI_READY_SOCKET ?? "unset"}`);
        return new Promise((resolve) => setTimeout(resolve, FOREVER_MS));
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

// Once main has installed its signal handlers, which it does before its first await.
if (process.env.FIXTURE_SAY_STARTED) setImmediate(() => process.stderr.write("started\n"));
await cli.main();
