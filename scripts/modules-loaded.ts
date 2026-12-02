import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { z } from "zod";

import { tempDir } from "./temp-dir.ts";

const RECORD_LOADS = new URL("./record-loads.ts", import.meta.url).href;
const Loaded = z.array(z.string());

export interface ModulesLoaded {
  readonly stdout: string;
  readonly loaded: readonly string[];
}

export const modulesLoadedBy = async (
  nodeArgs: readonly string[],
  { cwd }: { readonly cwd?: string } = {},
): Promise<ModulesLoaded> => {
  const record = join(await tempDir("agentcli-loads-"), "loaded.json");
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", RECORD_LOADS, ...nodeArgs],
    { cwd, env: { ...process.env, RECORD_LOADS_TO: record } },
  );
  const loaded = Loaded.parse(JSON.parse(await readFile(record, "utf8")));
  return { stdout, loaded: loaded.filter((url) => url !== RECORD_LOADS) };
};
