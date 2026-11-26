import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as fc from "fast-check";
import { expect, test } from "vitest";

import { errnoOf } from "../../src/setup/errors.ts";
import { isWithin, realpathLoose } from "../../src/setup/paths.ts";

const RUNS = 100;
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

const MAKE_STEPS_MAX = 200;

const isReal = (path: string): boolean => {
  try {
    realpathSync.native(path);
    return true;
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return false;
    throw error;
  }
};

const makeFolders = (path: string, budget = { steps: MAKE_STEPS_MAX }): void => {
  const parts = path.split("/");
  for (let end = 2; end <= parts.length; end += 1) {
    const prefix = parts.slice(0, end).join("/");
    while (!isReal(prefix)) {
      budget.steps -= 1;
      if (budget.steps < 0) throw new Error(`${path} needs more than ${MAKE_STEPS_MAX} folders.`);
      if (lstatSync(prefix, { throwIfNoEntry: false })?.isSymbolicLink()) {
        const target = readlinkSync(prefix);
        const from = realpathSync.native(parts.slice(0, end - 1).join("/") || "/");
        makeFolders(target.startsWith("/") ? target : `${from}/${target}`, budget);
      } else {
        mkdirSync(prefix);
      }
    }
  }
};

testWithPhysicalSymlinks(
  "realpathLoose is the path realpath gives once the missing folders on the way are made",
  async () => {
    await fc.assert(
      fc.asyncProperty(tree, async ({ entries, query }) => {
        const root = mkdtempSync(join(tmpdir(), "agentcli-paths-"));
        try {
          const base = join(root, ...Array.from({ length: BASE_DEPTH }, () => "w"));
          mkdirSync(base, { recursive: true });
          build(base, entries);
          const path = `${base}/${query.join("/")}`;
          let loose: string;
          try {
            loose = await realpathLoose(path);
          } catch (error) {
            expect(error).toMatchObject({ code: "ELOOP" });
            expect(() => realpathSync.native(path)).toThrow();
            return;
          }
          if (!isWithin(loose, realpathSync.native(root))) return;
          makeFolders(path);
          expect(realpathSync.native(path)).toBe(loose);
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }),
      { numRuns: RUNS },
    );
  },
  TIMEOUT_MS,
);
