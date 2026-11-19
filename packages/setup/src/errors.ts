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
    description: "The filesystem denied access to the npm prefix or the package's own files.",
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
