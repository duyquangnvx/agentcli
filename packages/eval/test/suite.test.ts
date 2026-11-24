import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

const NOTES_DIR = fileURLToPath(new URL("./fixtures/notes/", import.meta.url));

/** A suite of the notes CLI whose callbacks misbehave, each task in its own way. */
const MISBEHAVING = `
const setup = async ({ dir }) => ({ NOTES_FILE: dir + "/notes.json" });
const pass = async () => ({ passed: true });
const task = (id, rest) => ({ id, prompt: "Task " + id + ". Use the \`notes\` CLI.", setup, score: pass, ...rest });
export default {
  packageDir: ${JSON.stringify(NOTES_DIR)},
  tasks: [
    task(1, { score: async ({ answer }) => { throw new Error("boom " + answer + " notes list"); } }),
    task(2, { score: async () => ({ passed: "yes" }) }),
    task(3, { observation: { label: "seen", observe: (calls) => { throw new Error("boom " + calls[0]?.command); } } }),
    task(4, { observation: { label: "seen", observe: () => "maybe" } }),
    task(5, { setup: async () => { throw new Error("boom setup"); } }),
    task(6, { setup: async () => ({ PATH: "/boom" }) }),
    task(7, { score: async () => ({ passed: false }) }),
  ],
};
`;

test(
  "a suite callback that throws or returns the wrong shape makes its run an error with a fixed reason, and the batch goes on",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "eval-misbehaving-"));
    const suite = join(dir, "eval.mjs");
    await writeFile(suite, MISBEHAVING);
    const { result, report } = await batch(
      ["notesCount"],
      ["--suite", suite, "--repeats", "1", "--parallel", "1", "--runs", "7"],
    );
    expect(result.error).toBeUndefined();
    expect(result.data).toMatchObject({ runs: 7, passed: 0, failed: 1, errors: 6 });
    const reasons = report
      .split("## Runs")[1]
      ?.split("\n")
      .filter((line) => /^\| \d /.test(line))
      .map((line) => line.split(" | ")[5]);
    expect(reasons).toEqual([
      "score-threw",
      "score-invalid",
      "observation-threw",
      "observation-invalid",
      "setup-threw",
      "setup-invalid",
      "",
    ]);
    expect(`${report}${result.stdout}${result.stderr}`).not.toContain("boom");
  },
  TEST_TIMEOUT_MS,
);

/** A suite whose callbacks return values that break when read, or env a process cannot take. */
const HOSTILE = `
const setup = async ({ dir }) => ({ NOTES_FILE: dir + "/notes.json" });
const pass = async () => ({ passed: true });
const task = (id, rest) => ({ id, prompt: "Task " + id + ". Use the \`notes\` CLI.", setup, score: pass, ...rest });
const throwing = (key) => Object.defineProperty({}, key, { enumerable: true, get() { throw new Error("boom getter"); } });
export default {
  packageDir: ${JSON.stringify(NOTES_DIR)},
  tasks: [
    task(1, { score: async () => throwing("passed") }),
    task(2, { setup: async () => throwing("NOTES_FILE") }),
    task(3, { setup: async () => ({ NOTES_FILE: "boom\\u0000nul" }) }),
    task(4, { setup: async () => ({ "boom=name": "x" }) }),
  ],
};
`;

test(
  "a callback result whose getter throws, or env a process cannot take, makes only its run an error with a fixed reason",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "eval-hostile-"));
    const suite = join(dir, "eval.mjs");
    await writeFile(suite, HOSTILE);
    const { result, report } = await batch(
      ["notesCount"],
      ["--suite", suite, "--repeats", "1", "--parallel", "1", "--runs", "4"],
    );
    expect(result.error).toBeUndefined();
    expect(result.data).toMatchObject({ runs: 4, passed: 0, failed: 0, errors: 4 });
    const reasons = report
      .split("## Runs")[1]
      ?.split("\n")
      .filter((line) => /^\| \d /.test(line))
      .map((line) => line.split(" | ")[5]);
    expect(reasons).toEqual(["score-invalid", "setup-invalid", "setup-invalid", "setup-invalid"]);
    expect(`${report}${result.stdout}${result.stderr}`).not.toContain("boom");
  },
  TEST_TIMEOUT_MS,
);
