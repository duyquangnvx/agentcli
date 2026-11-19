import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { isNothingThere } from "./errors.ts";

/** Whether `path` is `folder` or lies inside it, comparing the paths as written. */
export const isWithin = (path: string, folder: string): boolean => {
  const rest = relative(folder, path);
  return rest === "" || (!isAbsolute(rest) && rest.split(sep)[0] !== "..");
};

/** Where `path` really is: its nearest existing folder with links followed, and the rest as written. */
export async function realpathLoose(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!isNothingThere(error)) throw error;
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(await realpathLoose(parent), basename(path));
  }
}
