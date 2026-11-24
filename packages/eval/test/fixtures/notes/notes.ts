import { readFile, writeFile } from "node:fs/promises";

import { createCli, defineCommand } from "@duyquangnvx/agentcli";
import { z } from "zod";

const Notes = z.array(z.string());
const env = z.object({ NOTES_FILE: z.string().describe("Path to the JSON file of notes") });

const read = async (file: string): Promise<string[]> =>
  Notes.parse(JSON.parse(await readFile(file, "utf8")));

const list = defineCommand({
  description: "List every note.",
  input: z.object({}),
  output: Notes,
  env,
  run: (_input, ctx) => read(ctx.env.NOTES_FILE),
});

const add = defineCommand({
  description: "Add a note and return every note.",
  input: z.object({ text: z.string().min(1).describe("What the note says") }),
  output: Notes,
  env,
  positionals: ["text"],
  effect: "write",
  plan: async ({ text }, ctx) => [...(await read(ctx.env.NOTES_FILE)), text],
  apply: async (notes, ctx) => {
    await writeFile(ctx.env.NOTES_FILE, JSON.stringify(notes));
    return notes;
  },
});

await createCli({ name: "notes", version: "0.1.0", commands: { list, add } }).main();
