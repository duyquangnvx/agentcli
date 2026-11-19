import { CliError } from "@duyquangnvx/agentcli";

export const SETUP_ERRORS = {
  NPM_FAILED: {
    exit: "failure",
    description:
      "npm exited non-zero, was stopped by a signal, or printed no single absolute global prefix; details hold its arguments and its stderr or stdout.",
  },
  PACKAGE_NOT_FOUND: {
    exit: "failure",
    description: "The registry has no such package; details name the package and the registry.",
  },
  WRITE_DENIED: {
    exit: "permission",
    description:
      "The filesystem denied access to the npm prefix, the package's own files, a Skill's folders or skills.json.",
  },
  SKILL_CONFLICT: {
    exit: "failure",
    description:
      "A Skill's copy or link path exists and skills.json does not record it, or a recorded link no longer points at its copy; details.path names it.",
  },
  SKILL_MISSING: {
    exit: "failure",
    description:
      "The installed package lacks a declared Skill's SKILL.md, so the Skills on the machine were left as they were.",
  },
  RECORD_INVALID: {
    exit: "failure",
    description: "skills.json is not JSON of the record's shape; details.path names it.",
  },
} as const;

export const SETUP_ONLY_ERRORS = {
  SKILL_INVALID: {
    exit: "failure",
    description:
      "The running package declares Skills that cannot be installed; details.issues lists what skillIssues reports.",
  },
} as const;

export const UPDATE_ONLY_ERRORS = {
  NOT_GLOBAL_INSTALL: {
    exit: "usage",
    description:
      "update was run from something other than an npm global install; the hint is the command that installs one.",
  },
} as const;

export const notGlobalInstall = (name: string, dir: string, setupLine: string): CliError =>
  new CliError(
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

export const isDenied = (error: unknown): boolean =>
  error instanceof Error && "code" in error && (error.code === "EACCES" || error.code === "EPERM");

export const writeDenied = (path: string): CliError =>
  new CliError("WRITE_DENIED", `Access to ${path} was denied.`, {
    hint: `Run it where it may read and write ${path}.`,
  });

export const deniedAsWriteDenied = async <T>(path: string, step: () => Promise<T>): Promise<T> => {
  try {
    return await step();
  } catch (error) {
    if (isDenied(error)) throw writeDenied(path);
    throw error;
  }
};

export const skillInvalid = (issues: readonly string[]): CliError =>
  new CliError("SKILL_INVALID", "This CLI's package.json declares Skills that cannot install.", {
    hint: "The package author must fix the issues in details.issues, which skillIssues(packageDir) reports, and publish again.",
    details: { issues },
  });

export const skillMissing = (skillFile: string): CliError =>
  new CliError("SKILL_MISSING", `The installed package has no ${skillFile}.`, {
    hint: "The package author must list the Skill folder in package.json files and publish again.",
  });

export const skillConflict = (path: string, cliName: string): CliError =>
  new CliError("SKILL_CONFLICT", `${path} exists, and ${cliName} did not install it.`, {
    hint: `remove \`${path}\` if it is an older copy of this Skill, then re-run \`${cliName} setup\``,
    details: { path },
  });

export const recordInvalid = (path: string, cliName: string, reason: string): CliError =>
  new CliError("RECORD_INVALID", `${path} is not a Skills record: ${reason}`, {
    hint: `remove \`${path}\` and the Skill folders it lists, then re-run \`${cliName} setup\``,
    details: { path },
  });
