import { CliError, type ErrorCodeDef, ExitCode, UsageError } from "../index.ts";

export const SETUP_ERRORS: Record<string, ErrorCodeDef> = {
  NOT_GLOBAL_INSTALL: {
    exit: "usage",
    description: "update was run from something other than an npm global install.",
  },
  NPM_FAILED: {
    exit: "failure",
    description:
      "npm exited non-zero, or printed no single absolute global prefix; details hold its arguments and its stderr or stdout.",
  },
  PACKAGE_NOT_FOUND: {
    exit: "failure",
    description: "The registry has no such package; details name the package and the registry.",
  },
  RECORD_INVALID: {
    exit: "failure",
    description: "skills.json is not valid JSON of the record's shape; details.path names it.",
  },
  SKILL_CONFLICT: {
    exit: "failure",
    description:
      "A Skill's copy or link path exists and skills.json does not record it; details.path names it.",
  },
  SKILL_MISSING: {
    exit: "failure",
    description: "The installed package does not hold its skill's SKILL.md.",
  },
  WRITE_DENIED: {
    exit: "permission",
    description: "The filesystem denied access to the npm prefix or the skill's folders.",
  },
};

export const notGlobalInstall = (name: string, dir: string, setupLine: string): UsageError =>
  new UsageError(
    "NOT_GLOBAL_INSTALL",
    `update upgrades only an npm global install of ${name}, and this one runs from ${dir}.`,
    { hint: setupLine },
  );

export const packageNotFound = (name: string, registry: string | null): CliError =>
  new CliError(
    "PACKAGE_NOT_FOUND",
    `${name} is not on ${registry ?? "the registry npm is configured with"}.`,
    {
      hint: "Check the package name and the registry, or publish the package first.",
      details: { package: name, registry },
    },
  );

export const skillMissing = (skillFile: string): CliError =>
  new CliError("SKILL_MISSING", `The installed package has no ${skillFile}.`, {
    hint: "The package author must list the skill folder in package.json files and publish again.",
  });

export const skillConflict = (path: string, cliName: string): CliError =>
  new CliError("SKILL_CONFLICT", `${path} exists, and ${cliName} did not install it.`, {
    hint: `remove \`${path}\` if it is an older copy of this Skill, then re-run \`${cliName} setup\``,
    details: { path },
  });

export const recordInvalid = (path: string, cliName: string, cause: Error): CliError =>
  new CliError("RECORD_INVALID", cause.message, {
    hint: `remove \`${path}\` and the Skill folders it lists, then re-run \`${cliName} setup\``,
    details: { path },
    cause,
  });

export const writeDenied = (path: string, cause?: unknown): CliError =>
  new CliError("WRITE_DENIED", `Access to ${path} was denied.`, {
    hint: `Run it where it may read and write ${path}.`,
    exitCode: ExitCode.permission,
    cause,
  });

export const isWriteDenied = (error: unknown): error is NodeJS.ErrnoException => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "EACCES" || code === "EPERM";
};

/** Runs `step`, turning a filesystem EACCES or EPERM into WRITE_DENIED naming `path`, or the path the error names. */
export const deniedAsWriteDenied = async <T>(step: () => Promise<T>, path?: string): Promise<T> => {
  try {
    return await step();
  } catch (error) {
    if (isWriteDenied(error)) throw writeDenied(path ?? error.path ?? "a setup folder", error);
    throw error;
  }
};
