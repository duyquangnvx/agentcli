import { constants, openAsBlob } from "node:fs";
import { access, stat } from "node:fs/promises";
import { basename } from "node:path";
import { CliError, ExitCode, UsageError } from "./errors.js";
import { isErrnoException } from "./util.js";

const DENIED = new Set(["EACCES", "EPERM"]);

// Returns the error unchanged when it is not one a caller can act on.
function openFailure(path: string, error: unknown): unknown {
  const code = isErrnoException(error) ? error.code : undefined;
  if (code === "ENOENT" || code === "ENOTDIR") {
    return new UsageError("FILE_NOT_FOUND", `No file at ${path}.`, {
      hint: "Check the path; a relative one counts from the working directory.",
      cause: error,
    });
  }
  if (code !== undefined && DENIED.has(code)) {
    return new CliError(
      "FILE_ACCESS_DENIED",
      `Cannot read ${path} (${code}).`,
      {
        hint: `Grant read access to ${path}, or pass a file that is readable.`,
        exitCode: ExitCode.permission,
        cause: error,
      },
    );
  }
  return error;
}

/** A file read from disk only as `fetch` sends it, checked first so a bad path fails before anything is sent. */
export async function openFile(path: string): Promise<File> {
  try {
    if (!(await stat(path)).isFile()) {
      throw new UsageError("NOT_A_FILE", `${path} is not a file.`, {
        hint: "Pass the path of a file, not a directory.",
      });
    }
    await access(path, constants.R_OK);
    return new File([await openAsBlob(path)], basename(path));
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw openFailure(path, error);
  }
}
