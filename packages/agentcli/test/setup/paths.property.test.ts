import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as fc from "fast-check";
import { expect, test } from "vitest";

import { errnoOf } from "../../src/setup/errors.ts";
import { realpathLoose } from "../../src/setup/paths.ts";

const RUNS = 300;
const TIMEOUT_MS = 60_000;
const BASE_DEPTH = 6;

// oxlint-disable-next-line vitest/no-disabled-tests -- Windows resolves ".." in a symlink's target before following the links in it, and making symlinks there needs a privilege.
const testWithPhysicalSymlinks = test.skipIf(process.platform === "win32");

const name = fc.constantFrom("a", "b", "c");
const step = fc.constantFrom("a", "b", "c", "..", ".");
const steps = fc.array(step, { minLength: 1, maxLength: 4 });

const entry = fc.record({
  at: fc.array(name, { minLength: 1, maxLength: 3 }),
  kind: fc.oneof(
    fc.constant({ kind: "folder" } as const),
    fc.record({ kind: fc.constant("link" as const), target: steps, absolute: fc.boolean() }),
  ),
});

const tree = fc.record({
  entries: fc.array(entry, { maxLength: 8 }),
  query: fc.array(step, { minLength: 1, maxLength: 6 }),
});

type Tree = typeof tree extends fc.Arbitrary<infer T> ? T : never;

const RULED_OUT = new Set(["EEXIST", "ENOENT", "ENOTDIR", "ELOOP"]);

const build = (base: string, entries: Tree["entries"]): void => {
  for (const { at, kind } of entries) {
    const path = join(base, ...at);
    try {
      if (kind.kind === "folder") mkdirSync(path, { recursive: true });
      else {
        mkdirSync(join(path, ".."), { recursive: true });
        const target = kind.target.join("/");
        symlinkSync(kind.absolute ? `${base}/${target}` : target, path);
      }
    } catch (error) {
      if (!RULED_OUT.has(errnoOf(error) ?? "")) throw error;
    }
  }
};

const SEEDS = [1, 2, 3, 4, 5];

type Native =
  | { readonly kind: "path"; readonly path: string }
  | { readonly kind: "error"; readonly code: string };

const nativeRealpath = (path: string): Native => {
  try {
    return { kind: "path", path: realpathSync.native(path) };
  } catch (error) {
    return { kind: "error", code: errnoOf(error) ?? "" };
  }
};

testWithPhysicalSymlinks.each(SEEDS)(
  "realpathLoose is the path realpath gives on a tree that exists, and ELOOP where it loops (seed %i)",
  async (seed) => {
    await fc.assert(
      fc.asyncProperty(tree, async ({ entries, query }) => {
        const root = mkdtempSync(join(tmpdir(), "agentcli-paths-"));
        try {
          const base = join(root, ...Array.from({ length: BASE_DEPTH }, () => "w"));
          mkdirSync(base, { recursive: true });
          build(base, entries);
          const path = `${base}/${query.join("/")}`;
          const native = nativeRealpath(path);
          if (native.kind === "path") expect(await realpathLoose(path)).toBe(native.path);
          else if (native.code === "ELOOP") {
            await expect(realpathLoose(path)).rejects.toMatchObject({ code: "ELOOP" });
          }
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }),
      { numRuns: RUNS, seed },
    );
  },
  TIMEOUT_MS,
);
