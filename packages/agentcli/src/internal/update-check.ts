import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { z } from "zod";

import { replaceWith } from "./atomic-file.ts";
import { jsonOrUndefined } from "./json.ts";
import { compareVersions, parseVersion, SEMVER, type Version } from "./version.ts";
import { xdgDir } from "./xdg.ts";

export const UPDATE_CHECK: unique symbol = Symbol("agentcli.updateCheck");

/** A command that carries the Update Check, which the kernel runs when `--version` asks for one. */
export interface UpdateCheckMarked<C> {
  readonly [UPDATE_CHECK]: C;
}

export const UPDATE_CHECK_VARIABLE = "AGENTCLI_UPDATE_CHECK";

const UPDATE_CHECK_STALE_MS: number = 24 * 60 * 60 * 1000;

const CACHE_FILE = "update-check.json";

/** What one Update Check finds: the registry's latest version, null when the running CLI is not npm's global install. */
export interface UpdateCheckFound {
  readonly latest: string | null;
  readonly global: boolean;
}

export const UpdateCheckFound: z.ZodType<UpdateCheckFound> = z.object({
  latest: z
    .string()
    .regex(SEMVER)
    .nullable()
    .describe("The registry's latest version; null when not a global install"),
  global: z.boolean().describe("Whether the running CLI is npm's global install"),
});

interface Entry {
  readonly checkedAt: string;
  readonly latest: string | null;
  readonly global: boolean | null;
  readonly error: string | null;
}

const Entry: z.ZodType<Entry> = z.object({
  checkedAt: z.iso.datetime(),
  latest: z.string().regex(SEMVER).nullable(),
  global: z.boolean().nullable(),
  error: z.string().nullable(),
});

/** What `--version` says of the latest version: both null when there is no answer. */
export type LatestKnown =
  | { readonly latest: string; readonly upToDate: boolean }
  | { readonly latest: null; readonly upToDate: null };

export const NO_LATEST: LatestKnown = { latest: null, upToDate: null };

export const isUpToDate = (running: Version, latest: string): boolean =>
  compareVersions(running, parseVersion(latest)) >= 0;

interface CachedLatest {
  readonly known: LatestKnown;
  readonly due: boolean;
}

/**
 * The Update Check's cache, one file under the CLI's XDG cache folder. `read` takes a missing, unreadable or malformed
 * file for none, and is `due` when it is that or a day old; a record replaces the file atomically, or rejects.
 */
export interface UpdateCache {
  readonly path: string;
  read(running: string, now: number): CachedLatest;
  recordFound(found: UpdateCheckFound, now: number): Promise<void>;
  recordFailed(why: string, now: number): Promise<void>;
}

type Env = Readonly<Record<string, string | undefined>>;

function readEntry(path: string): Entry | undefined {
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

async function writeEntry(path: string, entry: Entry): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await replaceWith(dirname(path), basename(path), `${JSON.stringify(entry, null, 2)}\n`);
}

const isStale = (entry: Entry, now: number): boolean => {
  const age = now - Date.parse(entry.checkedAt);
  return age < 0 || age > UPDATE_CHECK_STALE_MS;
};

const latestOf = (entry: Entry | undefined, running: string): LatestKnown => {
  if (entry?.global !== true || entry.latest === null || !SEMVER.test(running)) return NO_LATEST;
  return { latest: entry.latest, upToDate: isUpToDate(parseVersion(running), entry.latest) };
};

export function updateCacheOf(
  name: string,
  env: Env,
  home: string | undefined,
): UpdateCache | undefined {
  const dir = xdgDir("cache", name, env, home);
  if (dir === undefined) return undefined;
  const path = join(dir, CACHE_FILE);
  return {
    path,
    read: (running, now) => {
      const entry = readEntry(path);
      return { known: latestOf(entry, running), due: entry === undefined || isStale(entry, now) };
    },
    recordFound: (found, now) =>
      writeEntry(path, { checkedAt: new Date(now).toISOString(), ...found, error: null }),
    recordFailed: async (why, now) => {
      const previous = readEntry(path);
      await writeEntry(path, {
        checkedAt: new Date(now).toISOString(),
        latest: previous?.latest ?? null,
        global: previous?.global ?? null,
        error: why,
      });
    },
  };
}
