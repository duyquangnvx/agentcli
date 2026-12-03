import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { jsonOrUndefined } from "./json.ts";
import { SEMVER } from "./version.ts";
import { xdgDir } from "./xdg.ts";

export const UPDATE_CHECK: unique symbol = Symbol("agentcli.updateCheck");

/** A command that carries the Update Check, which the kernel runs when `--version` asks for one. */
export interface UpdateCheckMarked<C> {
  readonly [UPDATE_CHECK]: C;
}

export const UPDATE_CHECK_VARIABLE = "AGENTCLI_UPDATE_CHECK";

const UPDATE_CHECK_STALE_MS: number = 24 * 60 * 60 * 1000;

const CACHE_FILE = "update-check.json";

export interface UpdateCheckEntry {
  readonly checkedAt: string;
  readonly latest: string | null;
  readonly global: boolean | null;
  readonly error: string | null;
}

const Entry: z.ZodType<UpdateCheckEntry> = z.object({
  checkedAt: z.iso.datetime(),
  latest: z.string().regex(SEMVER).nullable(),
  global: z.boolean().nullable(),
  error: z.string().nullable(),
});

type Env = Readonly<Record<string, string | undefined>>;

export const updateCachePath = (
  name: string,
  env: Env,
  home: string | undefined,
): string | undefined => {
  const dir = xdgDir("cache", name, env, home);
  return dir === undefined ? undefined : join(dir, CACHE_FILE);
};

/** The cache at `path`; `undefined` when it is missing, unreadable or not an entry. */
export function readUpdateCache(path: string): UpdateCheckEntry | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error) return undefined;
    throw error;
  }
  const parsed = Entry.safeParse(jsonOrUndefined(text));
  return parsed.success ? parsed.data : undefined;
}

/** Writes beside the cache and renames into place, so a reader never sees half a file. */
export function writeUpdateCache(path: string, entry: UpdateCheckEntry): void {
  mkdirSync(dirname(path), { recursive: true });
  const partial = `${path}.${process.pid}.tmp`;
  writeFileSync(partial, `${JSON.stringify(entry, null, 2)}\n`);
  renameSync(partial, path);
}

/** Older than a day, or dated ahead of `now` by a clock set back since. */
export const isStale = (entry: UpdateCheckEntry, now: number): boolean => {
  const age = now - Date.parse(entry.checkedAt);
  return age < 0 || age > UPDATE_CHECK_STALE_MS;
};
