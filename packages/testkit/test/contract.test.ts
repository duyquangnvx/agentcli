import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { CONTRACT, contractCodes } from "../../agentcli/test/contract-codes.ts";
import {
  CANCEL_GRACE_MS,
  CONFIRMATION_REQUIRED,
  DISPOSE_GRACE_MS,
  FAILURE_CLASS_CODES,
  FRAMEWORK_LINE_KEYS,
  LINES_BEFORE_DATA,
  SIGTERM_EXIT_CODE,
  USAGE_EXIT_CODE,
  VALUED_FLAGS,
} from "../src/contract.ts";

const contract = readFile(CONTRACT, "utf8");

const sectionOf = async (heading: string): Promise<string> =>
  (await contract).split("\n### ").find((part) => part.startsWith(heading)) ?? "";

const sentenceWith = (text: string, words: string): string =>
  text.split(/(?<=\.)\s/).find((sentence) => sentence.includes(words)) ?? "";

const namesIn = (text: string): string[] =>
  [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? "");

const frameworkCodes = async (): Promise<ReadonlyMap<string, number>> =>
  (await contractCodes()).get("framework") ?? new Map();

test("the usage Exit Class is the contract's", async () => {
  const errors = await sectionOf("The Error Line, Exit Classes and Error Codes");
  expect(sentenceWith(errors, "exits with an Exit Class")).toContain(`${USAGE_EXIT_CODE} usage`);
});

test("CONFIRMATION_REQUIRED is a framework code that exits as a usage error", async () => {
  expect((await frameworkCodes()).get(CONFIRMATION_REQUIRED)).toBe(USAGE_EXIT_CODE);
});

test("the failure-class codes are exactly the codes the contract says mean a bug in the CLI, each exit 1", async () => {
  const errors = await sectionOf("The Error Line, Exit Classes and Error Codes");
  const bugCodes = namesIn(sentenceWith(errors, "mean a bug in the CLI"));
  expect([...FAILURE_CLASS_CODES].sort()).toEqual(bugCodes.sort());
  const codes = await frameworkCodes();
  expect([...FAILURE_CLASS_CODES].map((code) => codes.get(code))).toEqual(
    [...FAILURE_CLASS_CODES].map(() => 1),
  );
});

test("the Framework Line keys are the contract's, and those other than error are written before the data", async () => {
  const modes = await sectionOf("Output modes");
  const keyed =
    /the Framework Line: a JSON object keyed (.+?), last on stderr/.exec(modes)?.[1] ?? "";
  expect([...FRAMEWORK_LINE_KEYS].sort()).toEqual(namesIn(keyed).sort());
  expect(sentenceWith(modes, "under `2>&1`")).toContain("written before the data");
  expect([...LINES_BEFORE_DATA].sort()).toEqual(
    FRAMEWORK_LINE_KEYS.filter((key) => key !== "error").sort(),
  );
});

test("SIGTERM's exit code and the cancel and dispose graces are the contract's", async () => {
  const cancelling = await sectionOf("Cancelling a call");
  expect(cancelling).toContain(`${SIGTERM_EXIT_CODE} for SIGTERM`);
  expect(sentenceWith(cancelling, "keeps its own outcome")).toContain(
    `within ${CANCEL_GRACE_MS / 1_000} s`,
  );
  expect(sentenceWith(cancelling, "each `dispose` given its own")).toContain(
    `its own ${DISPOSE_GRACE_MS / 1_000} s`,
  );
});

test("each flag the testkit replaces with a value of its own is one the Command Line takes", async () => {
  const flags = namesIn(await sectionOf("The Command Line"));
  expect([...VALUED_FLAGS].filter((flag) => !flags.includes(flag))).toEqual([]);
});
