import { lstatSync, realpathSync, type Stats, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

import { errnoOf } from "../internal/guards.ts";

export type BlockedWhy = "file above" | "dangling link" | "loop" | "name too long";

interface Blocked {
  readonly kind: "blocked";
  readonly path: string;
  readonly why: BlockedWhy;
}

type Absent = { readonly kind: "missing" } | Blocked;

type Found = { readonly kind: "folder" } | { readonly kind: "file"; readonly regular: boolean };

type Followed = Absent | Found;

export type Present = Found | { readonly kind: "link"; readonly target: () => Followed };

export type WhatIsAt = Absent | Present;

const MISSING = { kind: "missing" } as const;
const FOLDER = { kind: "folder" } as const;

const UNREACHABLE = ["ENOENT", "ENOTDIR", "ELOOP", "ENAMETOOLONG"] as const;

type Unreachable = (typeof UNREACHABLE)[number];

const isUnreachable = (code: string | undefined): code is Unreachable =>
  UNREACHABLE.some((unreachable) => unreachable === code);

type Attempt<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: Unreachable };

const attempt = <T>(read: () => T): Attempt<T> => {
  try {
    return { ok: true, value: read() };
  } catch (error) {
    const code = errnoOf(error);
    if (isUnreachable(code)) return { ok: false, code };
    throw error;
  }
};

const blocked = (path: string, why: BlockedWhy): Blocked => ({ kind: "blocked", path, why });

const foundOf = (stats: Stats): Found =>
  stats.isDirectory() ? FOLDER : { kind: "file", regular: stats.isFile() };

const targetOf = (link: string): Followed => {
  const looked = attempt(() => statSync(link));
  if (looked.ok) return foundOf(looked.value);
  if (looked.code === "ELOOP") return blocked(link, "loop");
  if (looked.code === "ENAMETOOLONG") return blocked(link, "name too long");
  return looked.code === "ENOENT" ? MISSING : blocked(link, "dangling link");
};

const whyAbove = (target: Exclude<Followed, { readonly kind: "folder" }>): BlockedWhy => {
  if (target.kind === "file") return "file above";
  return target.kind === "missing" ? "dangling link" : target.why;
};

const pastAncestors = (path: string, code: Unreachable): WhatIsAt =>
  code === "ENAMETOOLONG" ? blocked(path, "name too long") : MISSING;

const isFolderParent = (path: string): boolean => {
  const parent = attempt(() => statSync(dirname(path)));
  return parent.ok && parent.value.isDirectory();
};

const blockingAbove = (path: string, code: Unreachable): WhatIsAt => {
  if (code === "ENOENT" && isFolderParent(path)) return MISSING;
  const { root } = parse(path);
  const parts = relative(root, path).split(sep).filter(Boolean);
  let at = root;
  for (const part of parts.slice(0, -1)) {
    at = join(at, part);
    const looked = attempt(() => lstatSync(at));
    if (!looked.ok) {
      return looked.code === "ENAMETOOLONG"
        ? blocked(at, "name too long")
        : pastAncestors(path, code);
    }
    if (looked.value.isDirectory()) continue;
    if (!looked.value.isSymbolicLink()) return blocked(at, "file above");
    const target = targetOf(at);
    if (target.kind !== "folder") return blocked(at, whyAbove(target));
  }
  return pastAncestors(path, code);
};

export function whatIsAt(path: string): WhatIsAt {
  const looked = attempt(() => lstatSync(path));
  if (!looked.ok) return blockingAbove(resolve(path), looked.code);
  if (!looked.value.isSymbolicLink()) return foundOf(looked.value);
  return { kind: "link", target: () => targetOf(path) };
}

const nameTooLong = (path: string): Error =>
  new Error(`${path} has a path component longer than the file system allows.`);

export function presentAt(path: string): Present | null {
  const answer = whatIsAt(path);
  if (answer.kind === "blocked" && answer.why === "name too long") throw nameTooLong(answer.path);
  return answer.kind === "missing" || answer.kind === "blocked" ? null : answer;
}

export function followedAt(path: string): Found | null {
  const present = presentAt(path);
  if (present === null || present.kind !== "link") return present;
  const target = present.target();
  if (target.kind === "blocked" && target.why === "name too long") throw nameTooLong(target.path);
  return target.kind === "folder" || target.kind === "file" ? target : null;
}

export const realpathOf = (path: string): string | null =>
  followedAt(path) === null ? null : realpathSync.native(path);

export const isRegularFile = (present: Present | null): boolean =>
  present?.kind === "file" && present.regular;

export const jsRealpathOf = (path: string): string | null => {
  const resolved = attempt(() => realpathSync(path));
  if (resolved.ok) return resolved.value;
  if (resolved.code === "ENAMETOOLONG") throw nameTooLong(path);
  return null;
};

export const isWithin = (path: string, folder: string): boolean => {
  const rest = relative(folder, path);
  return rest === "" || (!isAbsolute(rest) && rest.split(sep)[0] !== "..");
};

export function realpathLoose(path: string): string {
  const real = realpathOf(path);
  if (real !== null) return real;
  const parent = dirname(path);
  if (parent === path) throw new Error(`The root ${path} does not resolve.`);
  return join(realpathLoose(parent), basename(path));
}

export interface InTheWay {
  readonly path: string;
  readonly kind: "dangling link" | "not a folder";
}

const blockedBy = ({ path, why }: Blocked): InTheWay => {
  if (why === "name too long") throw nameTooLong(path);
  return { path, kind: why === "dangling link" ? "dangling link" : "not a folder" };
};

const linkInTheWay = (path: string, target: Followed): InTheWay | null => {
  if (target.kind === "folder") return null;
  if (target.kind === "file") return { path, kind: "not a folder" };
  if (target.kind === "missing") return { path, kind: "dangling link" };
  if (target.why === "name too long") throw nameTooLong(target.path);
  return { path, kind: target.why === "loop" ? "not a folder" : "dangling link" };
};

export function inTheWayOf(folder: string): InTheWay | null {
  const answer = whatIsAt(folder);
  switch (answer.kind) {
    case "missing":
    case "folder":
      return null;
    case "file":
      return { path: folder, kind: "not a folder" };
    case "blocked":
      return blockedBy(answer);
    case "link":
      return linkInTheWay(folder, answer.target());
  }
}
