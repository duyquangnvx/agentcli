import { defineCommand, outputFile } from "@duyquangnvx/agentcli";
import { z } from "zod";

import { load, storeEnv } from "../store.ts";

export const report = defineCommand({
  description: "Write every todo as a Markdown checklist into an Output File and print its path.",
  input: z.object({}),
  output: z.object({ report: outputFile, todos: z.number().int() }),
  env: storeEnv,
  savesFiles: true,
  examples: [{ input: {} }],
  async run(_input, ctx) {
    const todos = await load(ctx.env);
    const lines = todos.map((t) => `- [${t.done ? "x" : " "}] #${t.id} ${t.title} (${t.priority})`);
    const markdown = ["# Todos", "", ...lines, ""].join("\n");
    return {
      report: await ctx.saveFile(markdown, { type: "text/markdown" }),
      todos: todos.length,
    };
  },
  render: ({ report: file, todos }) => `${todos} todos written to ${file.path}`,
});
