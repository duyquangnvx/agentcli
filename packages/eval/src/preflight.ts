import { lstat, mkdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { findOnPath } from "./claude.ts";
import { checkReportName } from "./report.ts";

const RESULTS_DIR = fileURLToPath(new URL("../results", import.meta.url));
const SETTINGS_MARKERS = ["CLAUDE.md", "CLAUDE.local.md", ".claude"];
const PLAIN_WORD = /^[A-Za-z0-9._:/=-]+$/;

/** The env every command that spawns `claude` declares. */
export const runEnv = {
  CLAUDE_CODE_OAUTH_TOKEN: z
    .string()
    .min(1)
    .describe("Claude subscription OAuth token, passed only to each run's environment"),
  PATH: z.string().default("").describe("Where `claude` is looked up"),
  EVAL_RESULTS_DIR: z
    .string()
    .default(RESULTS_DIR)
    .describe("Folder reports are written to and the estimate reads"),
  TMPDIR: z
    .string()
    .default(tmpdir())
    .describe(
      "Folder each run's temporary folder is made in; no Claude Code settings may lie above it",
    ),
};

/** The errors every command that spawns `claude` declares, so a Refusal's code is one of them. */
export const runErrors = {
  RUNS_MISMATCH: {
    exit: "usage",
    description: "--runs is missing or differs from the planned count.",
  },
  RESULTS_DIR_UNUSABLE: {
    exit: "failure",
    description: "EVAL_RESULTS_DIR cannot be read, created or written.",
  },
  RUN_FOLDER_UNSAFE: {
    exit: "failure",
    description: "TMPDIR lies under Claude Code settings a run would load.",
  },
  CLAUDE_NOT_FOUND: { exit: "failure", description: "No `claude` on PATH." },
} as const;

export interface Refusal {
  readonly kind: "refused";
  readonly code: keyof typeof runErrors;
  readonly message: string;
  readonly hint: string;
  readonly details?: Readonly<Record<string, number>>;
}

const refused = (
  code: Refusal["code"],
  message: string,
  hint: string,
  details?: Refusal["details"],
): Refusal => ({ kind: "refused", code, message, hint, ...(details ? { details } : {}) });

export const shellWord = (value: string): string =>
  PLAIN_WORD.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;

export const codeOf = (error: unknown): string =>
  error instanceof Error && "code" in error ? String(error.code) : "unknown error";

const givenRuns = (confirmed: number | null): string =>
  confirmed === null ? "No --runs given" : `--runs ${confirmed}`;

export function checkRuns(confirmed: number | null, planned: number): Refusal | null {
  if (confirmed === planned) return null;
  return refused(
    "RUNS_MISMATCH",
    `${givenRuns(confirmed)}, but the plan is ${planned} ${planned === 1 ? "run" : "runs"}.`,
    `Check the plan and its estimate with --dry-run, then pass --runs ${planned} to start it.`,
    { plannedRuns: planned },
  );
}

/** Creates the results folder if missing and checks it takes the longest name a report of `stem` may get. */
export async function checkResults(dir: string, stem: string): Promise<Refusal | null> {
  try {
    await mkdir(dir, { recursive: true });
    await checkReportName(dir, stem);
    return null;
  } catch (error) {
    return refused(
      "RESULTS_DIR_UNUSABLE",
      `Cannot write to ${dir}: ${codeOf(error)}.`,
      "Point EVAL_RESULTS_DIR at a folder you can write that takes file names of 255 bytes.",
    );
  }
}

async function settingsAbove(base: string): Promise<string | null> {
  for (let dir = base; ; dir = dirname(dir)) {
    for (const marker of SETTINGS_MARKERS) {
      const path = join(dir, marker);
      const found = await lstat(path).then(
        () => true,
        () => false,
      );
      if (found) return path;
    }
    if (dirname(dir) === dir) return null;
  }
}

/** Resolves the folder runs are made in, refusing one under Claude Code settings a run's walk up from its cwd would load. */
export async function runFolderBase(tmp: string): Promise<string | Refusal> {
  let path: string;
  try {
    path = await realpath(tmp);
  } catch (error) {
    return refused(
      "RUN_FOLDER_UNSAFE",
      `Cannot resolve TMPDIR ${tmp}: ${codeOf(error)}.`,
      "Point TMPDIR at an existing folder outside any checkout.",
    );
  }
  const settings = await settingsAbove(path);
  if (settings === null) return path;
  return refused(
    "RUN_FOLDER_UNSAFE",
    `Run folders in ${path} would load ${settings}.`,
    "Point TMPDIR at a folder with no CLAUDE.md, CLAUDE.local.md or .claude/ in it or above it.",
  );
}

export async function claudeOnPath(path: string): Promise<string | Refusal> {
  return (
    (await findOnPath("claude", path)) ??
    refused(
      "CLAUDE_NOT_FOUND",
      "No `claude` on PATH.",
      "Install Claude Code, or put the folder holding `claude` on PATH.",
    )
  );
}
