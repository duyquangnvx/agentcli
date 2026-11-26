import { lstat, readlink, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { errnoOf, isNothingThere } from "./errors.ts";

export const isWithin = (path: string, folder: string): boolean => {
  const rest = relative(folder, path);
  return rest === "" || (!isAbsolute(rest) && rest.split(sep)[0] !== "..");
};

export async function realpathLoose(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!isNothingThere(error)) throw error;
    if (errnoOf(error) === "ENOENT" && (await isSymlink(path))) {
      return realpathLoose(resolve(await realpathLoose(dirname(path)), await readlink(path)));
    }
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(await realpathLoose(parent), basename(path));
  }
}

const isSymlink = async (path: string): Promise<boolean> => {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch (error) {
    if (isNothingThere(error)) return false;
    throw error;
  }
};
