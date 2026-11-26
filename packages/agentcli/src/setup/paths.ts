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

const isSymlink = async (path: string): Promise<boolean> => {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch (error) {
    if (MISSING.has(errnoOf(error) ?? "")) return false;
    throw error;
  }
};

export class TooManySymlinksError extends Error {
  readonly code = "ELOOP";

  constructor(path: string) {
    super(`More than ${SYMLINK_HOPS_MAX} symlinks to follow in ${path}.`);
    this.name = "TooManySymlinksError";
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
    if (await isSymlink(next)) {
      hops += 1;
      if (hops > SYMLINK_HOPS_MAX) throw new TooManySymlinksError(path);
      const target = await readlink(next);
      const targetRoot = parse(target).root;
      if (isAbsolute(target)) real = targetRoot;
      steps = [...stepsOf(target, isAbsolute(target) ? targetRoot : ""), ...steps];
      continue;
    }
    real = next;
  }
  return real;
}
