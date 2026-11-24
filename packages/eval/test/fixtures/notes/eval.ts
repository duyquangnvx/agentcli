import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Suite, Verdict } from "../../../src/suite.ts";

const START = ["Water the plants", "Call the bank"];
const ADA = "Call Ada";

const notesIn = async (dir: string): Promise<unknown> =>
  JSON.parse(await readFile(join(dir, "notes.json"), "utf8"));

const setup = async ({ dir }: { readonly dir: string }) => {
  const file = join(dir, "notes.json");
  await writeFile(file, JSON.stringify(START));
  return { NOTES_FILE: file };
};

const fail = (reason: string): Verdict => ({ passed: false, reason });

const suite: Suite = {
  packageDir: import.meta.dirname,
  tasks: [
    {
      id: 1,
      prompt: `Add a note saying "${ADA}". Use the \`notes\` CLI.`,
      setup,
      score: async ({ dir }) => {
        const notes = await notesIn(dir);
        return JSON.stringify(notes) === JSON.stringify([...START, ADA])
          ? { passed: true }
          : fail(`the notes are ${JSON.stringify(notes)}`);
      },
    },
    {
      id: 2,
      prompt:
        "How many notes are there? Use the `notes` CLI. End your reply with one line `ANSWER: <n>`.",
      setup,
      score: async ({ answer }) =>
        answer === String(START.length) ? { passed: true } : fail(`the answer is ${answer}`),
    },
  ],
};

export default suite;
