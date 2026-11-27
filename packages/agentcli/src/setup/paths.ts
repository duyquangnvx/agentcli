import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, parse, relative, sep } from "node:path";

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
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(await realpathLoose(parent), basename(path));
  }
}

export interface InTheWay {
  readonly path: string;
  readonly kind: "dangling link" | "not a folder";
}

type Component = "nothing" | "folder" | InTheWay["kind"];

const symlinkTarget = async (path: string): Promise<Component> => {
  try {
    return (await stat(path)).isDirectory() ? "folder" : "not a folder";
  } catch (error) {
    if (errnoOf(error) === "ENOENT" || errnoOf(error) === "ENOTDIR") return "dangling link";
    if (errnoOf(error) === "ELOOP") return "not a folder";
    throw error;
  }
};

const componentAt = async (path: string): Promise<Component> => {
  try {
    const stats = await lstat(path);
    if (stats.isDirectory()) return "folder";
    return stats.isSymbolicLink() ? await symlinkTarget(path) : "not a folder";
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return "nothing";
    throw error;
  }
};

export async function inTheWayOf(folder: string): Promise<InTheWay | null> {
  const { root } = parse(folder);
  let path = root;
  for (const part of relative(root, folder).split(sep).filter(Boolean)) {
    path = join(path, part);
    const component = await componentAt(path);
    if (component === "nothing") return null;
    if (component !== "folder") return { path, kind: component };
  }
  return null;
}
