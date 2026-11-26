import { CliError } from "../index.ts";
import { frameworkError } from "../internal/errors.ts";
import type { InTheWay } from "./paths.ts";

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
      "A Skill's copy or link path is in the way: skills.json does not record it and it is not the same Skill to adopt, a recorded link points elsewhere, the backup of a Skill to adopt would go through something other than a real folder or over something already there, or the folder the Skills are copied or linked into, or a folder above it, is a file, a dangling symlink or a symlink loop; details.path names it.",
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
  SKILL_INVALID: {
    exit: "failure",
    description:
      "The running package, the registry or the installed package declares Skills that cannot be installed; details.issues lists them.",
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

export const errnoOf = (error: unknown): string | undefined =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;

export const isDenied = (error: unknown): boolean =>
  errnoOf(error) === "EACCES" || errnoOf(error) === "EPERM";

const NOTHING_THERE = new Set(["ENOENT", "ENOTDIR", "ELOOP"]);

export const isNothingThere = (error: unknown): boolean => NOTHING_THERE.has(errnoOf(error) ?? "");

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

export const deniedSync = <T>(path: string, step: () => T): T => {
  try {
    return step();
  } catch (error) {
    if (isDenied(error)) throw writeDenied(path);
    throw error;
  }
};

export const skillInvalid = (issues: readonly string[], where: string): CliError =>
  new CliError("SKILL_INVALID", `${where} declares Skills that cannot install.`, {
    hint: "The package author must fix the issues in details.issues, which skillIssues(packageDir) reports, and publish again.",
    details: { issues },
  });

export const skillMissing = (skillFile: string): CliError =>
  new CliError("SKILL_MISSING", `The installed package has no ${skillFile}.`, {
    hint: "The package author must list the Skill folder in package.json files and publish again.",
  });

export const skillConflict = (path: string, cliName: string): CliError =>
  new CliError(
    "SKILL_CONFLICT",
    `${path} is not what ${cliName} installed there: it did not install it and it is not the same Skill, or a link it installed points elsewhere.`,
    {
      hint: `\`${path}\` is in the way: move it aside if it is an older copy of this Skill or holds changes you do not need, then re-run \`${cliName} setup\``,
      details: { path },
    },
  );

export const folderInTheWay = ({ path, kind }: InTheWay, cliName: string): CliError =>
  new CliError(
    "SKILL_CONFLICT",
    kind === "dangling link"
      ? `${path} is a symlink to a folder that does not exist, so the Skills folder cannot be made through it.`
      : `${path} is not a folder, so the Skills folder cannot be made through it.`,
    {
      hint:
        kind === "dangling link"
          ? `create the folder \`${path}\` points to, or remove the link, then re-run \`${cliName} setup\``
          : `\`${path}\` is in the way: move it aside, then re-run \`${cliName} setup\``,
      details: { path },
    },
  );

export const recordInvalid = (path: string, cliName: string, reason: string): CliError =>
  new CliError("RECORD_INVALID", `${path} is not a Skills record: ${reason}`, {
    hint: `inspect \`${path}\` and the paths it names: once none of them is in use, move the file aside and re-run \`${cliName} setup\``,
    details: { path },
  });

export const claudeConfigInCopies = (): CliError =>
  frameworkError(
    "ENV_INVALID",
    "Invalid environment variable: CLAUDE_CONFIG_DIR, whose skills folder is ~/.agents/skills, where the Skills are copied, or lies inside it.",
    {
      hint: "Fix CLAUDE_CONFIG_DIR (Claude Code's config folder) so its skills folder lies outside ~/.agents/skills, and re-run.",
      details: { missing: [], invalid: ["CLAUDE_CONFIG_DIR"] },
    },
  );

export const claudeConfigUnresolvable = (reason: string): CliError =>
  frameworkError(
    "ENV_INVALID",
    `Invalid environment variable: CLAUDE_CONFIG_DIR, whose skills folder ${reason}.`,
    {
      hint: "Fix CLAUDE_CONFIG_DIR (Claude Code's config folder) so its skills folder resolves, and re-run.",
      details: { missing: [], invalid: ["CLAUDE_CONFIG_DIR"] },
    },
  );

export const claudeConfigNotFolder = (): CliError =>
  frameworkError(
    "ENV_INVALID",
    "Invalid environment variable: CLAUDE_CONFIG_DIR, which is not a folder or lies under something that is not a folder.",
    {
      hint: "Fix CLAUDE_CONFIG_DIR (Claude Code's config folder) so it names a folder or a path that does not exist yet, and re-run.",
      details: { missing: [], invalid: ["CLAUDE_CONFIG_DIR"] },
    },
  );
