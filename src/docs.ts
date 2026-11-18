import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface DocFile {
  /** Relative to the docs folder. */
  readonly path: string;
  /** The file's first heading, or null when it has none. */
  readonly title: string | null;
}

export interface Docs {
  /** Absolute path of the docs folder. */
  readonly path: string;
  readonly files: readonly DocFile[];
}

const HEADING = /^#{1,6}\s+(.+?)\s*#*\s*$/m;

/** The Markdown files directly in the docs folder, by name. */
export function readDocs(path: string): Docs {
  const files = readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .sort()
    .map((name) => ({
      path: name,
      title: HEADING.exec(readFileSync(join(path, name), "utf8"))?.[1] ?? null,
    }));
  return { path, files };
}
