import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

import { type Blocked, nameTooLong, realpathOf, type Followed, whatIsAt } from "./what-is-at.ts";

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
