import { lstat, readlink } from "node:fs/promises";
import { dirname, isAbsolute, join, parse, posix, relative, sep } from "node:path";

import { errnoOf } from "./errors.ts";

const SYMLINK_HOPS_MAX = 40;

export const isWithin = (path: string, folder: string): boolean => {
  const rest = relative(folder, path);
  return rest === "" || (!isAbsolute(rest) && rest.split(sep)[0] !== "..");
};

const stepsOf = (path: string, root: string): string[] =>
  path.slice(root.length).replaceAll(posix.sep, sep).split(sep);

const MISSING = new Set(["ENOENT", "ENOTDIR"]);

const kindAt = async (path: string): Promise<"link" | "folder" | "missing"> => {
  try {
    const stats = await lstat(path);
    if (stats.isSymbolicLink()) return "link";
    return stats.isDirectory() ? "folder" : "missing";
  } catch (error) {
    if (MISSING.has(errnoOf(error) ?? "")) return "missing";
    throw error;
  }
};

export class SymlinkLoopError extends Error {
  readonly code = "ELOOP";

  constructor(path: string) {
    super(`More than ${SYMLINK_HOPS_MAX} symlinks to follow in ${path}.`);
    this.name = "SymlinkLoopError";
  }
}

export async function realpathLoose(path: string): Promise<string> {
  const { root } = parse(path);
  let real = root;
  let steps = stepsOf(path, root);
  let hops = 0;
  while (steps.length > 0) {
    const [step = "", ...rest] = steps;
    steps = rest;
    if (step === "" || step === ".") continue;
    if (step === "..") {
      real = dirname(real);
      continue;
    }
    const next = join(real, step);
    const found = await kindAt(next);
    if (found === "link") {
      hops += 1;
      if (hops > SYMLINK_HOPS_MAX) throw new SymlinkLoopError(path);
      const target = await readlink(next);
      const targetRoot = parse(target).root;
      if (isAbsolute(target)) real = targetRoot;
      steps = [...stepsOf(target, isAbsolute(target) ? targetRoot : ""), ...steps];
      continue;
    }
    if (found === "missing") return join(next, ...steps);
    real = next;
  }
  return real;
}
