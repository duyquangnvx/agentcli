import { CliError, type ErrorCodeDef, ExitCode, UsageError } from "../index.ts";

export const SETUP_ERRORS: Record<string, ErrorCodeDef> = {
  NOT_GLOBAL_INSTALL: {
    exit: "usage",
    description: "update was run from something other than an npm global install.",
  },
  NPM_FAILED: {
    exit: "failure",
    description: "npm exited non-zero; details hold its arguments and the end of its stderr.",
  },
  WRITE_DENIED: {
    exit: "permission",
    description: "Writing the npm prefix or the skill was denied.",
  },
};

export const notGlobalInstall = (name: string, dir: string, setupLine: string): UsageError =>
  new UsageError(
    "NOT_GLOBAL_INSTALL",
    `update upgrades only an npm global install of ${name}, and this one runs from ${dir}.`,
    { hint: setupLine },
  );

export const writeDenied = (path: string, cause?: unknown): CliError =>
  new CliError("WRITE_DENIED", `Writing ${path} was denied.`, {
    hint: `Run it where it may write to ${path}.`,
    exitCode: ExitCode.permission,
    cause,
  });

export const isWriteDenied = (error: unknown): error is NodeJS.ErrnoException => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "EACCES" || code === "EPERM";
};
