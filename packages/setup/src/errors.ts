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
    description: "The filesystem denied access to the npm prefix.",
  },
} as const;

export const packageNotFound = (name: string, registry: string | null): CliError =>
  new CliError(
    "PACKAGE_NOT_FOUND",
    `${name} is not on ${registry ?? "the registry npm is configured with"}.`,
    {
      hint: "Check the package name and the registry, or publish the package first.",
      details: { package: name, registry },
    },
  );

export const writeDenied = (path: string): CliError =>
  new CliError("WRITE_DENIED", `Access to ${path} was denied.`, {
    hint: `Run it where it may read and write ${path}.`,
  });
