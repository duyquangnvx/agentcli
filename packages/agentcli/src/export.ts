import { join } from "node:path";

import { z } from "zod";

import type { ListShape } from "./command.ts";
import { Cancelled, signalOf } from "./deadline.ts";
import type { Failure } from "./errors.ts";
import { createNew } from "./internal/atomic-file.ts";
import type { Clock } from "./job.ts";
import { type OutputFile, outputNameOf } from "./output-file.ts";
import { serialized } from "./output.ts";

/** The field the framework adds to a List Command's input: write every page into one JSONL Output File. */
export const EXPORT = "export";

/** The most items `--export` writes when `--limit` is not given. */
export const EXPORT_LIMIT = 10_000;

const EXPORT_TYPE = "application/jsonl";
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

/** A page that failed during an export, with the error it failed with as `cause`; the file keeps every line written before it. */
export class ExportFailed extends Error {
  readonly progress: ExportProgress;

  constructor(progress: ExportProgress, cause: unknown) {
    super(`The export stopped after ${progress.count} items.`, { cause });
    this.name = "ExportFailed";
    this.progress = progress;
  }
}

export interface Exporting {
  readonly folder: string;
  readonly commandPath: readonly string[];
  readonly label: string;
  readonly clock: Clock;
  readonly signal: AbortSignal;
  readonly total: number;
  readonly pageSize: number;
  readonly cursor: string | undefined;
  readonly page: (limit: number, cursor: string | undefined) => Promise<ExportPage>;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function withProgress(details: unknown, where: object): object {
  if (details === undefined) return where;
  return isRecord(details) ? { ...details, ...where } : { error: details, ...where };
}

/** A failed page's failure as the export's: its details carry how far the export got, and its hint the call that resumes it. */
export function exportFailure(failure: Failure, progress: ExportProgress, resume: string): Failure {
  const { count, path, cursor } = progress;
  const where = { export: { count, path, ...(cursor === undefined ? {} : { cursor }) } };
  const back = `Resume the export with: ${resume}`;
  return {
    ...failure,
    details: withProgress(failure.details, where),
    hint: failure.hint ? `${failure.hint} ${back}` : back,
  };
}

const linesOf = (items: readonly unknown[], label: string): string =>
  items.map((item) => `${serialized(item, label)}\n`).join("");

/** Writes pages into a new JSONL Output File as each arrives, until none remain or `total` items are written. */
export async function exportPages(exporting: Exporting): Promise<Exported> {
  const { folder, label, signal, total, pageSize } = exporting;
  const { name, file } = await createNew(
    folder,
    outputNameOf(exporting.commandPath, exporting.clock, EXPORT_EXTENSION),
  );
  const path = join(folder, name);
  let count = 0;
  let cursor = exporting.cursor;
  try {
    for (;;) {
      try {
        const page = await exporting.page(Math.min(pageSize, total - count), cursor);
        await file.writeFile(linesOf(page.items, label));
        count += page.items.length;
        cursor = page.cursor;
      } catch (error) {
        if (error instanceof Cancelled) throw error;
        throw new ExportFailed({ count, path, cursor }, error);
      }
      if (cursor === undefined || count >= total) break;
      if (signal.aborted) throw new Cancelled(signalOf(signal));
    }
    const { size } = await file.stat();
    return { count, file: { path, size, type: EXPORT_TYPE }, cursor };
  } finally {
    await file.close();
  }
}
