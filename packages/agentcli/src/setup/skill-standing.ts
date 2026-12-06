import { createHash } from "node:crypto";
import { lstat, readdir, readFile, readlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";

import { deniedAsWriteDenied } from "./errors.ts";
import { type Present, presentAt, realpathLoose, realpathOf } from "./what-is-at.ts";

export type Claim =
  | { readonly kind: "copy"; readonly hash: string }
  | { readonly kind: "link"; readonly copy: string }
  | { readonly kind: "linkCopy"; readonly hash: string; readonly copy: string };

const pathsUnder = async (dir: string, below = ""): Promise<string[]> => {
  const entries = await readdir(join(dir, below), { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(below, entry.name);
      return entry.isDirectory() ? [path, ...(await pathsUnder(dir, path))] : [path];
    }),
  );
  return nested.flat();
};

export async function hashOf(dir: string): Promise<string> {
  const hash = createHash("sha256");
  const paths = (await pathsUnder(dir)).toSorted((a, b) => (a < b ? -1 : Number(a > b)));
  for (const path of paths) {
    const full = join(dir, path);
    const stats = await lstat(full);
    if (stats.isSymbolicLink()) {
      hash.update(`l\0${path}\0${await readlink(full)}\0`);
    } else if (stats.isFile()) {
      hash.update(`f\0${path}\0${stats.size}\0`);
      hash.update(await readFile(full));
    } else {
      hash.update(`${stats.isDirectory() ? "d" : "o"}\0${path}\0`);
    }
  }
  return hash.digest("hex");
}

const linkTargetOf = (link: string, copy: string): string =>
  relative(realpathLoose(dirname(link)), realpathLoose(copy));

export async function linksTo(at: string, copy: string): Promise<boolean> {
  const target = realpathOf(at);
  if (target !== null) return target === realpathOf(copy);
  const text = await readlink(at);
  if (isAbsolute(text)) return realpathLoose(text) === realpathLoose(copy);
  return text === linkTargetOf(at, copy);
}

export type Standing = "ours" | "changed" | "theirs";

async function standingOf(
  at: string,
  present: Present,
  claim: Claim | undefined,
): Promise<Standing> {
  if (claim === undefined) return "theirs";
  if (claim.kind !== "copy" && present.kind === "link") {
    return (await linksTo(at, claim.copy)) ? "ours" : "theirs";
  }
  if (claim.kind === "link" || present.kind !== "folder") return "theirs";
  return (await hashOf(at)) === claim.hash ? "ours" : "changed";
}

export const standingIfThere = async (
  path: string,
  claim: Claim | undefined,
): Promise<Standing | null> => {
  const present = presentAt(path);
  return present === null ? null : standingOf(path, present, claim);
};

export const standingAt = (path: string, claim: Claim | undefined): Promise<Standing | null> =>
  deniedAsWriteDenied(path, () => standingIfThere(path, claim));
