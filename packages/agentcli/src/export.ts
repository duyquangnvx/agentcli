import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { ListShape } from "./command.ts";
import { Cancelled, signalOf } from "./deadline.ts";
import { BUG_HINT, type CliError, type Failure, frameworkError } from "./errors.ts";
import type { SwitchedRefusal } from "./global-flags.ts";
import { createNew, moveFile, openTemporary, removeFile } from "./internal/atomic-file.ts";
import { isRecord } from "./internal/guards.ts";
import { OUTPUT_DIR, type OutputFile, outputNameOf, type Saving } from "./output-file.ts";
import { serialized } from "./output.ts";

/** The field the framework adds to a List Command's input: write every page into one JSONL Output File. */
export const EXPORT = "export";

/** The most items `--export` writes when `--limit` is not given. */
export const EXPORT_LIMIT = 10_000;

const EXPORT_TYPE = "application/jsonl";

export const OUTPUT_DIR_HINT = "--output-dir names where --export writes; add --export";

/** `--per-page` and `--page-size` would set the page size, which a List Command's author owns, so under `--export` they say `--limit` is the total (ADR 0051). */
export const PAGE_SIZE_UNDER_EXPORT: SwitchedRefusal = {
  kind: "switched",
  flags: ["--per-page", "--page-size"],
  under: EXPORT,
  hint: (typed) =>
    `Under --${EXPORT}, --limit is the total number of items to write, and each page is the command's own size; drop ${typed}.`,
};

/** Whether a List Command's input names an Output Folder that nothing would write to. */
export const strayOutputDir = (
  input: Readonly<Record<string, unknown>>,
  savesFiles: boolean,
): boolean => !savesFiles && input[OUTPUT_DIR] !== undefined && input[EXPORT] !== true;
const EXPORT_EXTENSION = "jsonl";

/** The fields `list` adds to a List Command's input, `limit` defaulting to `limit`. */
export const listShape = (limit: number): ListShape => ({
  limit: z
    .number()
    .int()
    .min(1)
    .default(limit)
    .describe(
      `The maximum number of items to return; under --${EXPORT}, the total to write, ${EXPORT_LIMIT} by default`,
    ),
  cursor: z
    .string()
    .optional()
    .describe("Where to continue, taken from a previous call's next.cursor"),
});

export const exportShape: { readonly [EXPORT]: z.ZodOptional<z.ZodBoolean> } = {
  [EXPORT]: z
    .boolean()
    .optional()
    .describe(
      "Write every page as JSONL into an Output File, one item per line, and print its count and file instead of the items",
    ),
};

/** One page of a List Command: its items, checked and as they print, and the cursor when more remain. */
export interface ExportPage {
  readonly items: readonly unknown[];
  readonly cursor: string | undefined;
}

/** How far an export got: the lines in its file, and the cursor the next page starts from. */
export interface ExportProgress {
  readonly count: number;
  readonly path: string;
  readonly cursor: string | undefined;
}

/** A finished export; `cursor` is set when it stopped at its total with items left. */
export interface Exported {
  readonly count: number;
  readonly file: OutputFile;
  readonly cursor: string | undefined;
}

/** A page that failed during an export, with the error it failed with as `cause`; the file keeps every line written before it. `resumable` is false for a bug in the command, which resuming would repeat. */
export class ExportFailed extends Error {
  readonly progress: ExportProgress;
  readonly resumable: boolean;

  constructor(progress: ExportProgress, cause: unknown, resumable: boolean) {
    super(`The export stopped after ${progress.count} items.`, { cause });
    this.name = "ExportFailed";
    this.progress = progress;
    this.resumable = resumable;
  }
}

export interface Exporting extends Saving {
  readonly label: string;
  readonly total: number;
  readonly pageSize: number;
  readonly cursor: string | undefined;
  readonly page: (limit: number, cursor: string | undefined) => Promise<ExportPage>;
}

interface ExportDetails {
  readonly export: { readonly count: number; readonly path: string; readonly cursor?: string };
}

function withProgress(
  details: unknown,
  where: ExportDetails,
): ExportDetails & Readonly<Record<string, unknown>> {
  if (details === undefined) return { ...where };
  return isRecord(details) ? { ...details, ...where } : { error: details, ...where };
}

/** A failed page's failure as the export's: its details carry how far the export got, and its hint the call that resumes it, when there is one. */
export function exportFailure(
  failure: Failure,
  progress: ExportProgress,
  resume: string | undefined,
): Failure {
  const { count, path, cursor } = progress;
  const where: ExportDetails = {
    export: { count, path, ...(cursor === undefined ? {} : { cursor }) },
  };
  const details = withProgress(failure.details, where);
  if (resume === undefined) return { ...failure, details };
  const back = `Resume the export with: ${resume}`;
  return { ...failure, details, hint: failure.hint ? `${failure.hint} ${back}` : back };
}

const stuckCursor = (label: string, cursor: string): CliError =>
  frameworkError(
    "OUTPUT_INVALID",
    `"${label}" returned the cursor it was called with, ${JSON.stringify(cursor)}, so its export would never end.`,
    { hint: BUG_HINT },
  );

const linesOf = (items: readonly unknown[], label: string): string =>
  items.map((item) => `${serialized(item, label)}\n`).join("");

interface Written {
  readonly count: number;
  readonly size: number;
  readonly cursor: string | undefined;
}

type Ended =
  | { readonly kind: "done"; readonly written: Written }
  | {
      readonly kind: "failed";
      readonly written: Written;
      readonly cause: unknown;
      readonly resumable: boolean;
    };

async function writePages(file: FileHandle, exporting: Exporting): Promise<Ended> {
  const { label, signal, total, pageSize } = exporting;
  let written: Written = { count: 0, size: 0, cursor: exporting.cursor };
  for (;;) {
    const { count, size, cursor } = written;
    let page: ExportPage;
    try {
      page = await exporting.page(Math.min(pageSize, total - count), cursor);
    } catch (error) {
      if (error instanceof Cancelled) throw error;
      return { kind: "failed", written, cause: error, resumable: true };
    }
    if (cursor !== undefined && page.cursor === cursor) {
      return { kind: "failed", written, cause: stuckCursor(label, cursor), resumable: false };
    }
    let text: string;
    try {
      text = linesOf(page.items, label);
      await file.writeFile(text);
    } catch (error) {
      return { kind: "failed", written, cause: error, resumable: true };
    }
    written = {
      count: count + page.items.length,
      size: size + Buffer.byteLength(text),
      cursor: page.cursor,
    };
    if (written.cursor === undefined || written.count >= total) return { kind: "done", written };
    if (signal.aborted) throw new Cancelled(signalOf(signal));
  }
}

/** Writes pages as each arrives into a temporary file, until none remain or `total` items are written, then publishes it as a new JSONL Output File holding only whole pages; a cancelled export leaves nothing behind. */
export async function exportPages(exporting: Exporting): Promise<Exported> {
  const { folder, signal } = exporting;
  const { name, file: claim } = await createNew(
    folder,
    outputNameOf(exporting.commandPath, exporting.clock, EXPORT_EXTENSION),
  );
  await claim.close();
  const path = join(folder, name);
  let temporary: Awaited<ReturnType<typeof openTemporary>>;
  try {
    temporary = await openTemporary(folder, name);
  } catch (error) {
    await removeFile(path);
    throw error;
  }
  const discard = async (): Promise<void> => {
    await removeFile(temporary.path);
    await removeFile(path);
  };
  let ended: Ended;
  try {
    ended = await writePages(temporary.file, exporting);
    await temporary.file.truncate(ended.written.size);
  } catch (error) {
    await temporary.file.close();
    await discard();
    throw error;
  }
  await temporary.file.close();
  if (signal.aborted) {
    await discard();
    throw new Cancelled(signalOf(signal));
  }
  try {
    await moveFile(temporary.path, path);
  } catch (error) {
    await discard();
    throw error;
  }
  const { count, size, cursor } = ended.written;
  if (ended.kind === "failed") {
    throw new ExportFailed({ count, path, cursor }, ended.cause, ended.resumable);
  }
  return { count, file: { path, size, type: EXPORT_TYPE }, cursor };
}
