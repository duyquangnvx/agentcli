import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

import { isNothingThere } from "./errors.ts";

export const isWithin = (path: string, folder: string): boolean => {
  const rest = relative(folder, path);
  return rest === "" || (!isAbsolute(rest) && rest.split(sep)[0] !== "..");
};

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
