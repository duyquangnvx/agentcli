import { randomInt, randomUUID } from "node:crypto";
import { mkdir, open } from "node:fs/promises";
import { join, resolve } from "node:path";

import { z } from "zod";

import type { Clock } from "./clock.ts";
import { Cancelled, signalOf } from "./deadline.ts";
import { frameworkError } from "./errors.ts";
import {
  DIR_MODE,
  FILE_MODE,
  type FileContent,
  placeNew,
  removeFile,
} from "./internal/atomic-file.ts";
import { errnoOf } from "./internal/guards.ts";
import { OUTPUT_DIR_ENV, OUTPUT_FILE_ID } from "./internal/output-file-names.ts";

const TYPE_BY_EXTENSION = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".svg", "image/svg+xml"],
  [".avif", "image/avif"],
  [".pdf", "application/pdf"],
  [".txt", "text/plain"],
  [".md", "text/markdown"],
  [".csv", "text/csv"],
  [".json", "application/json"],
  [".xml", "application/xml"],
  [".html", "text/html"],
  [".mp3", "audio/mpeg"],
  [".wav", "audio/wav"],
  [".ogg", "audio/ogg"],
  [".mp4", "video/mp4"],
  [".webm", "video/webm"],
  [".mov", "video/quicktime"],
  [".zip", "application/zip"],
  [".gz", "application/gzip"],
]);

/** The MIME type the table gives `extension`, written without its dot, or "". */
export const typeOfExtension = (extension: string): string =>
  TYPE_BY_EXTENSION.get(`.${extension.toLowerCase()}`) ?? "";

const extensionOf = (type: string): string | undefined =>
  [...TYPE_BY_EXTENSION].find(([, each]) => each === type.toLowerCase())?.[0].slice(1);

/** An Output File as a command's `output` declares it, such as `z.object({ image: outputFile })`. */
export const outputFile: z.ZodObject<{
  path: z.ZodString;
  size: z.ZodNumber;
  type: z.ZodString;
}> = z
  .object({
    path: z.string().describe("The file's absolute path"),
    size: z.number().int().min(0).describe("The file's size in bytes"),
    type: z.string().describe('The MIME type of its content, or "" when unknown'),
  })
  .describe("A file the command wrote on this machine, for content too large or binary to print")
  .meta({ id: OUTPUT_FILE_ID });

function claimsOutputFileId(schema: z.ZodType): boolean {
  let claimed = false;
  z.toJSONSchema(schema, {
    io: "output",
    unrepresentable: "any",
    metadata: z.registry(),
    override: ({ zodSchema }) => {
      if (zodSchema !== outputFile && z.globalRegistry.get(zodSchema)?.id === OUTPUT_FILE_ID) {
        claimed = true;
      }
    },
  });
  return claimed;
}

/** An issue for each of a command's schemas, by role, that gives `outputFile`'s id to a schema of its own. */
export const outputFileIdIssues = (
  schemas: Readonly<Record<string, z.ZodType | undefined>>,
): string[] =>
  Object.entries(schemas)
    .filter(([, schema]) => schema !== undefined && claimsOutputFileId(schema))
    .map(
      ([role]) =>
        `The schema id "${OUTPUT_FILE_ID}" is outputFile's, but ${role} gives it to another schema; rename that schema's id.`,
    );

/** A file `ctx.saveFile` wrote into the Output Folder, which prints as it is. */
export type OutputFile = z.output<typeof outputFile>;

/** What `ctx.saveFile` writes: a `Blob` keeps its `type` unless `options.type` names another. */
export type SaveData = Blob | Uint8Array | string | ReadableStream<Uint8Array>;

/** `type` is the content's MIME type, by default the `Blob`'s, else the one `extension` names; `extension` is the name's, by default the one `type` names, else none. */
export interface SaveFileOptions {
  readonly type?: string;
  readonly extension?: string;
}

/** What only a command that declares `savesFiles: true` gets: `saveFile`, which writes `data` as a new Output File, whole or not at all, and returns it to print. */
export interface SaveFileContext {
  saveFile(data: SaveData, options?: SaveFileOptions): Promise<OutputFile>;
}

/** The variable every CLI on agentcli reads for the Output Folder. */
export const OutputDirEnv: z.ZodObject<{ AGENTCLI_OUTPUT_DIR: z.ZodOptional<z.ZodString> }> =
  z.object({
    AGENTCLI_OUTPUT_DIR: z
      .string()
      .optional()
      .describe(
        "Folder to write Output Files into, instead of .<bin>/output/ in the working folder; a relative one counts from the working folder",
      ),
  });

/** The input field `savesFiles` adds: `--output-dir`. */
export const OUTPUT_DIR = "outputDir";

export const outputDirShape: { readonly outputDir: z.ZodOptional<z.ZodString> } = {
  outputDir: z
    .string()
    .min(1)
    .optional()
    .describe(
      `Folder to write Output Files into; a relative one counts from the working folder. Default ${OUTPUT_DIR_ENV}, else .<bin>/output/ in the working folder`,
    ),
};

const REFUSED: ReadonlySet<string> = new Set(["EPERM", "EROFS", "EACCES"]);
const NOT_A_FOLDER: ReadonlySet<string> = new Set(["EEXIST", "ENOTDIR"]);
const IGNORE_EVERYTHING = "*\n";
const NAME_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const NAME_RANDOM_LENGTH = 4;
const EXTENSION = /^[A-Za-z0-9]+(?:[.+-][A-Za-z0-9]+)*$/;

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

/** `flag` is `--output-dir` and `env` is `AGENTCLI_OUTPUT_DIR`, each when given. */
export interface FolderChoice {
  readonly flag: string | undefined;
  readonly env: string | undefined;
  readonly cwd: string;
  readonly bin: string;
}

/** The Output Folder a call writes to, made and checked writable before the command's work starts. */
export async function outputFolder({ flag, env, cwd, bin }: FolderChoice): Promise<string> {
  const named = flag ?? env;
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

const stampOf = (ms: number): string =>
  `${new Date(ms).toISOString().slice(0, "YYYY-MM-DDTHH:MM:SS".length).replaceAll(/[-:]/g, "")}Z`;

const randomPart = (): string =>
  Array.from(
    { length: NAME_RANDOM_LENGTH },
    () => NAME_ALPHABET[randomInt(NAME_ALPHABET.length)],
  ).join("");

/** Names for a new Output File of the command at `commandPath`: the path, the time and random characters, then `extension` when there is one. */
export const outputNameOf =
  (commandPath: readonly string[], clock: Clock, extension: string): (() => string) =>
  () =>
    `${[...commandPath, stampOf(clock.now()), randomPart()].join("-")}${extension === "" ? "" : `.${extension}`}`;

const givenExtension = (options: SaveFileOptions): string | undefined =>
  options.extension?.replace(/^\./, "");

function extensionFor(options: SaveFileOptions, type: string): string {
  const extension = givenExtension(options) ?? extensionOf(type) ?? "";
  if (extension !== "" && !EXTENSION.test(extension)) {
    throw new Error(
      `ctx.saveFile: expected an extension of letters and digits, such as "png", got ${JSON.stringify(options.extension)}.`,
    );
  }
  return extension;
}

function typeFor(data: SaveData, options: SaveFileOptions): string {
  if (options.type !== undefined) return options.type;
  if (data instanceof Blob && data.type !== "") return data.type;
  return typeOfExtension(givenExtension(options) ?? "");
}

const contentOf = (data: SaveData): FileContent => (data instanceof Blob ? data.stream() : data);

export interface Saving {
  readonly folder: string;
  readonly commandPath: readonly string[];
  readonly clock: Clock;
  readonly signal: AbortSignal;
}

/** `ctx.saveFile` for a call that writes into `folder`. */
export const saverOf =
  ({ folder, commandPath, clock, signal }: Saving): SaveFileContext["saveFile"] =>
  async (data, options = {}) => {
    const type = typeFor(data, options);
    const extension = extensionFor(options, type);
    const nameOf = outputNameOf(commandPath, clock, extension);
    if (signal.aborted) throw new Cancelled(signalOf(signal));
    try {
      const { name, size } = await placeNew(folder, nameOf, contentOf(data), signal);
      return { path: join(folder, name), size, type };
    } catch (error) {
      if (signal.aborted) throw new Cancelled(signalOf(signal));
      throw error;
    }
  };

/** `ctx.saveFile` of a command that does not declare `savesFiles: true`, reached only past its type. */
export const undeclaredSaver =
  (label: string): SaveFileContext["saveFile"] =>
  () =>
    Promise.reject(
      new Error(`"${label}" calls ctx.saveFile but does not declare savesFiles: true.`),
    );
