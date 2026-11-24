import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

const PACKAGE = fileURLToPath(new URL("..", import.meta.url));
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const LINK = /\[[^\]]*\]\(([^)\s]+)\)/g;
const HEADING = /^#{1,6}\s+(.*?)\s*#*$/;
const EXTERNAL = /^[a-z]+:/i;

const markdownIn = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return markdownIn(path);
    return entry.name.endsWith(".md") ? [path] : [];
  });

const proseLines = (file: string): string[] => {
  let fence: string | undefined;
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => {
      const marker = FENCE.exec(line)?.[1];
      if (marker !== undefined && (fence === undefined || marker.startsWith(fence))) {
        fence = fence === undefined ? marker : undefined;
        return false;
      }
      return fence === undefined;
    });
};

// GitHub's heading anchors: lowercase, punctuation dropped, spaces as hyphens.
const slugOf = (heading: string): string =>
  heading
    .toLowerCase()
    .replace(/[`*_]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s/g, "-");

const anchorsOf = (file: string): Set<string> =>
  new Set(
    proseLines(file).flatMap((line) => {
      const heading = HEADING.exec(line)?.[1];
      return heading === undefined ? [] : [slugOf(heading)];
    }),
  );

const files = [join(PACKAGE, "README.md"), ...markdownIn(join(PACKAGE, "docs"))];

test.each(files.map((file) => [relative(PACKAGE, file), file]))(
  "every relative link in %s reaches a file and heading that exist",
  (_name, file) => {
    const broken = proseLines(file).flatMap((line) =>
      [...line.matchAll(LINK)].flatMap(([, target = ""]) => {
        if (EXTERNAL.test(target)) return [];
        const [path = "", anchor] = target.split("#");
        const resolved = path === "" ? file : join(dirname(file), path);
        if (!existsSync(resolved)) return [target];
        if (anchor !== undefined && !anchorsOf(resolved).has(anchor)) return [target];
        return [];
      }),
    );
    expect(broken).toEqual([]);
  },
);
