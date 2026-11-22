import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { batch, TEST_TIMEOUT_MS } from "./eval-batch.ts";

const NOTES_SUITE = fileURLToPath(new URL("./fixtures/notes/eval.ts", import.meta.url));

test(
  "--suite runs another CLI's own tasks with that CLI on PATH and reports its completion per task",
  async () => {
    const { fake, result, report } = await batch(
      ["notesAdd", "notesCount", "notesAddWrong", "notesCount"],
      [
        "--suite",
        NOTES_SUITE,
        "--mode",
        "without-skill",
        "--repeats",
        "2",
        "--parallel",
        "1",
        "--runs",
        "4",
      ],
    );
    expect(result.error).toBeUndefined();
    expect(result.data).toMatchObject({ runs: 4, passed: 3, failed: 1, errors: 0 });
    const prompts = (await fake.started()).map((run) => run.argv.at(-1));
    expect(prompts).toEqual([
      'Add a note saying "Call Ada". Use the `notes` CLI.',
      "How many notes are there? Use the `notes` CLI. End your reply with one line `ANSWER: <n>`.",
      'Add a note saying "Call Ada". Use the `notes` CLI.',
      "How many notes are there? Use the `notes` CLI. End your reply with one line `ANSWER: <n>`.",
    ]);
    expect(report).toMatch(/\| 1 \| checkout \| without-skill \| 1\/2 \|/);
    expect(report).toMatch(/\| 2 \| checkout \| without-skill \| 2\/2 \|/);
    expect(report).toContain('the notes are ["Water the plants","Call the bank","Call Bob"]');
  },
  TEST_TIMEOUT_MS,
);
