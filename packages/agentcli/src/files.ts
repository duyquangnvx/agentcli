import { constants, openAsBlob } from "node:fs";
import { access, stat } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";

import { CliError, frameworkError } from "./errors.ts";
import { errnoOf } from "./internal/guards.ts";

const DENIED = new Set(["EACCES", "EPERM"]);

const openedAt = new WeakMap<File, string>();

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

const typeOf = (path: string): string => typeOfExtension(extname(path).slice(1));

/** The first extension the table gives `type`, without its dot. */
export const extensionOf = (type: string): string | undefined =>
  [...TYPE_BY_EXTENSION].find(([, each]) => each === type.toLowerCase())?.[0].slice(1);

/** The failure a caller can act on, or the error unchanged. */
function openFailure(path: string, error: unknown): unknown {
  const code = errnoOf(error);
  if (code === "ENOENT" || code === "ENOTDIR") {
    return frameworkError("FILE_NOT_FOUND", `No file at ${path}.`, {
      hint: "Check the path; a relative one counts from the working directory.",
      cause: error,
    });
  }
  if (code !== undefined && DENIED.has(code)) {
    return frameworkError("FILE_ACCESS_DENIED", `Cannot read ${path} (${code}).`, {
      hint: `Grant read access to ${path}, or pass a file that is readable.`,
      cause: error,
    });
  }
  return error;
}

/** A file read from disk only as `fetch` sends it, a relative `path` counting from `cwd`, checked first so a bad path fails before anything is sent. */
export async function openFile(path: string, cwd: string): Promise<File> {
  const absolute = resolve(cwd, path);
  try {
    if (!(await stat(absolute)).isFile()) {
      throw frameworkError("NOT_A_FILE", `${path} is not a file.`, {
        hint: "Pass the path of a file, not a directory.",
      });
    }
    await access(absolute, constants.R_OK);
    const file = new File([await openAsBlob(absolute)], basename(absolute), {
      type: typeOf(absolute),
    });
    openedAt.set(file, absolute);
    return file;
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw openFailure(path, error);
  }
}

export const openedPath = (file: File): string | undefined => openedAt.get(file);
