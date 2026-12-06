import { randomUUID } from "node:crypto";
import { mkdir, open } from "node:fs/promises";
import { join, resolve } from "node:path";

import { z } from "zod";

import type { Files } from "./called-input.ts";
import type { Clock } from "./clock.ts";
import type { EnvSource } from "./config-dir.ts";
import { beforeSignal } from "./deadline.ts";
import { envSource, isSet } from "./env.ts";
import { frameworkError } from "./errors.ts";
import { DIR_MODE, FILE_MODE, removeFile } from "./internal/atomic-file.ts";
import { errnoOf } from "./internal/guards.ts";
import { OUTPUT_DIR_ENV } from "./internal/output-file-names.ts";
import { type SaveFileContext, saverOf, undeclaredSaver } from "./output-file.ts";

type SaveFile = SaveFileContext["saveFile"];

export type OutputFolder =
  | { readonly kind: "none"; readonly saveFile: SaveFile }
  | { readonly kind: "saves"; readonly folder: string; readonly saveFile: SaveFile }
  | {
      readonly kind: "exports";
      readonly folder: string;
      readonly total: number;
      readonly saveFile: SaveFile;
    };

export interface FolderCall {
  readonly files: Files;
  readonly savesFiles: boolean;
  readonly commandPath: readonly string[];
  readonly label: string;
  readonly bin: string;
  readonly cwd: string;
  readonly env: EnvSource;
  readonly envFile: string | undefined;
  readonly clock: Clock;
  readonly signal: AbortSignal;
}

const OutputDirEnv: z.ZodObject<{ [OUTPUT_DIR_ENV]: z.ZodOptional<z.ZodString> }> = z.object({
  [OUTPUT_DIR_ENV]: z
    .string()
    .optional()
    .describe(
      "Folder to write Output Files into, instead of .<bin>/output/ in the working folder; a relative one counts from the working folder",
    ),
});

export const folderEnv = (writesFiles: boolean): readonly z.ZodObject[] =>
  writesFiles ? [OutputDirEnv] : [];

const REFUSED: ReadonlySet<string> = new Set(["EPERM", "EROFS", "EACCES"]);
const NOT_A_FOLDER: ReadonlySet<string> = new Set(["EEXIST", "ENOTDIR"]);
const IGNORE_EVERYTHING = "*\n";

function notWritable(folder: string, error: unknown): unknown {
  const code = errnoOf(error) ?? "";
  if (!REFUSED.has(code) && !NOT_A_FOLDER.has(code)) return error;
  const why = NOT_A_FOLDER.has(code) ? "a file is in the way" : code;
  return frameworkError("OUTPUT_NOT_WRITABLE", `Cannot write Output Files to ${folder} (${why}).`, {
    hint: `Set ${OUTPUT_DIR_ENV} or pass --output-dir to a folder this call can write, then re-run.`,
    details: { folder },
    cause: error,
  });
}

async function ignoreAll(folder: string): Promise<void> {
  let file: Awaited<ReturnType<typeof open>>;
  try {
    file = await open(join(folder, ".gitignore"), "wx", FILE_MODE);
  } catch (error) {
    if (errnoOf(error) === "EEXIST") return;
    throw error;
  }
  try {
    await file.writeFile(IGNORE_EVERYTHING);
  } finally {
    await file.close();
  }
}

async function probeOnce(folder: string): Promise<void> {
  const path = join(folder, `.probe-${randomUUID()}.tmp`);
  const file = await open(path, "wx", FILE_MODE);
  await file.close();
  await removeFile(path);
}

async function madeFolder(
  outputDir: string | undefined,
  { env, envFile, cwd, bin }: FolderCall,
): Promise<string> {
  const fromEnv = (await envSource(env, envFile, cwd))[OUTPUT_DIR_ENV];
  const named = outputDir ?? (isSet(fromEnv) ? fromEnv : undefined);
  const folder = named === undefined ? join(cwd, `.${bin}`, "output") : resolve(cwd, named);
  try {
    await mkdir(folder, { recursive: true, mode: DIR_MODE });
    if (named === undefined) await ignoreAll(folder);
    await probeOnce(folder);
  } catch (error) {
    throw notWritable(folder, error);
  }
  return folder;
}

export async function outputFolderOf(call: FolderCall): Promise<OutputFolder> {
  const { files, savesFiles, label } = call;
  if (files.kind === "none") return { kind: "none", saveFile: undeclaredSaver(label) };
  const folder = await beforeSignal(madeFolder(files.outputDir, call), call.signal);
  const saveFile = savesFiles
    ? saverOf({ folder, commandPath: call.commandPath, clock: call.clock, signal: call.signal })
    : undeclaredSaver(label);
  return files.kind === "saves"
    ? { kind: "saves", folder, saveFile }
    : { kind: "exports", folder, total: files.total, saveFile };
}
