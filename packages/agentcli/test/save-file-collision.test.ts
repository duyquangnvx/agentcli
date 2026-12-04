import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test, vi } from "vitest";
import { z } from "zod";

import { tempDir } from "../../../scripts/temp-dir.ts";
import { type Clock, createCli, defineCommand, outputFile } from "../src/index.ts";

const draws = vi.hoisted(() => ({ queue: [] as number[] }));

vi.mock(import("node:crypto"), async (importOriginal) => {
  const crypto = await importOriginal();
  return { ...crypto, randomInt: (max: number) => draws.queue.shift() ?? crypto.randomInt(max) };
});

const NOON = Date.UTC(2026, 11, 4, 12);
const frozen: Clock = { now: () => NOON, sleep: async () => undefined };
const Saved = z.object({ file: outputFile });

const cli = createCli({
  name: "notes",
  version: "1.0.0",
  commands: {
    save: defineCommand({
      description: "Save text.",
      input: z.object({ text: z.string().describe("What to save") }),
      output: Saved,
      savesFiles: true,
      run: async ({ text }, ctx) => ({ file: await ctx.saveFile(text, { extension: "txt" }) }),
    }),
  },
});

const AAAA = [0, 0, 0, 0];
const BBBB = [1, 1, 1, 1];
const CLAIM_ATTEMPTS = 5;

test("a name another Output File holds is never overwritten: the save takes a new suffix", async () => {
  const cwd = await tempDir("agentcli-collide-");
  draws.queue = [...AAAA, ...AAAA, ...BBBB];
  const first = Saved.parse(
    (await cli.run(["save", "--text", "first"], { cwd, clock: frozen })).data,
  );
  const second = Saved.parse(
    (await cli.run(["save", "--text", "second"], { cwd, clock: frozen })).data,
  );
  expect(first.file.path).toBe(join(cwd, ".notes", "output", "save-20261204T120000Z-aaaa.txt"));
  expect(second.file.path).toBe(join(cwd, ".notes", "output", "save-20261204T120000Z-bbbb.txt"));
  expect(await readFile(first.file.path, "utf8")).toBe("first");
  expect(await readFile(second.file.path, "utf8")).toBe("second");
});

test("a save that finds no free name fails INTERNAL and leaves the existing file as it was", async () => {
  const cwd = await tempDir("agentcli-collide-");
  draws.queue = [...AAAA];
  const first = Saved.parse(
    (await cli.run(["save", "--text", "first"], { cwd, clock: frozen })).data,
  );
  draws.queue = Array.from({ length: CLAIM_ATTEMPTS }, () => AAAA).flat();
  const r = await cli.run(["save", "--text", "second"], { cwd, clock: frozen });
  expect(r.error?.code).toBe("INTERNAL");
  expect(await readFile(first.file.path, "utf8")).toBe("first");
  expect(await readdir(join(cwd, ".notes", "output"))).toEqual([
    ".gitignore",
    "save-20261204T120000Z-aaaa.txt",
  ]);
});
