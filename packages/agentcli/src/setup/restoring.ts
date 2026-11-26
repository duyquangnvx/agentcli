import type { Stats } from "node:fs";
import { lstat, readlink, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, parse, sep } from "node:path";

import { isNothingThere } from "./errors.ts";
import { realpathLoose } from "./paths.ts";

export interface Restore {
  readonly aside: string;
  readonly path: string;
}

export interface Restoring {
  readonly byPath: ReadonlyMap<string, string>;
  readonly byRealPath: ReadonlyMap<string, string>;
}

export const NOTHING_RESTORED: Restoring = { byPath: new Map(), byRealPath: new Map() };

const realPathOf = async (path: string): Promise<string> =>
  join(await realpathLoose(dirname(path)), basename(path));

export const restoringOf = async (restore: readonly Restore[]): Promise<Restoring> => ({
  byPath: new Map(restore.map(({ aside, path }) => [path, aside])),
  byRealPath: new Map(
    await Promise.all(
      restore.map(async ({ aside, path }) => [await realPathOf(path), aside] as const),
    ),
  ),
});

export const locationOf = (path: string, restoring: Restoring): string =>
  restoring.byPath.get(path) ?? path;

export const lstatOrNull = async (path: string): Promise<Stats | null> => {
  try {
    return await lstat(path);
  } catch (error) {
    if (isNothingThere(error)) return null;
    throw error;
  }
};

const realpathOrNull = async (path: string): Promise<string | null> => {
  try {
    return await realpath(path);
  } catch (error) {
    if (isNothingThere(error)) return null;
    throw error;
  }
};

const MAX_LINKS = 40;

const SEPARATORS = sep === "\\" ? /[\\/]/ : /\//;

const partsOf = (path: string): string[] =>
  path.split(SEPARATORS).filter((part) => part !== "" && part !== ".");

interface Walk {
  readonly done: string;
  readonly pending: readonly string[];
}

const startOf = (path: string, pending: readonly string[] = []): Walk => {
  const { root } = parse(path);
  return { done: root, pending: [...partsOf(path.slice(root.length)), ...pending] };
};

export async function realpathAsRestored(
  path: string,
  restoring: Restoring,
): Promise<string | null> {
  if (restoring.byRealPath.size === 0) return realpathOrNull(path);
  let { done, pending } = startOf(path);
  let links = 0;
  while (pending.length > 0) {
    const [part = "", ...rest] = pending;
    pending = rest;
    if (part === "..") {
      done = dirname(done);
      continue;
    }
    const next = join(done, part);
    const at = restoring.byRealPath.get(next) ?? next;
    const stats = await lstatOrNull(at);
    if (stats === null) return null;
    if (stats.isSymbolicLink()) {
      links += 1;
      if (links > MAX_LINKS) return null;
      const text = await readlink(at);
      ({ done, pending } = isAbsolute(text)
        ? startOf(text, pending)
        : { done, pending: [...partsOf(text), ...pending] });
      continue;
    }
    if (pending.length > 0 && !stats.isDirectory()) return null;
    done = next;
  }
  return done;
}
