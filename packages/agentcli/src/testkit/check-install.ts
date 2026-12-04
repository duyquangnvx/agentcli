import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { z } from "zod";

import { jsonOrUndefined } from "../internal/json.ts";

const VERSION_DEADLINE_MS = 30_000;

const InstalledManifest = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  bin: z.union([z.string().min(1), z.record(z.string(), z.string().min(1))]).optional(),
});
type InstalledManifest = z.infer<typeof InstalledManifest>;

const VersionOutput = z.object({ version: z.string() });

interface Bin {
  readonly name: string;
  readonly file: string;
}

const unscoped = (name: string): string => name.replace(/^@[^/]+\//, "");

function readManifest(path: string): InstalledManifest {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot read ${path}: ${reason}`, { cause: error });
  }
  const parsed = InstalledManifest.safeParse(jsonOrUndefined(text));
  if (!parsed.success) {
    throw new Error(
      `${path} is not a package.json with a name, a version and a bin: ${z.prettifyError(parsed.error)}`,
    );
  }
  return parsed.data;
}

function binOf(installed: string, manifestPath: string, { name, bin }: InstalledManifest): Bin {
  const own = unscoped(name);
  const bins = Object.entries(typeof bin === "string" ? { [own]: bin } : (bin ?? {}));
  const picked =
    bins.find(([binName]) => binName === own) ?? (bins.length === 1 ? bins[0] : undefined);
  if (picked !== undefined) return { name: picked[0], file: resolve(installed, picked[1]) };
  if (bins.length === 0)
    throw new Error(`${manifestPath} declares no bin, so there is no CLI to start.`);
  const names = bins.map(([binName]) => binName).join(", ");
  throw new Error(
    `${manifestPath} declares the bins ${names} and none is named ${own}, so it is unclear which one to check.`,
  );
}

/**
 * Checks a CLI installed from its tarball: the bin named after the package without its scope, else its only bin, starts with `--version` under this Node, the Update Check silenced, and reports the installed `package.json`'s version.
 * Throws an `Error` naming what is wrong.
 */
export function checkInstall(installed: string): void {
  const manifestPath = join(installed, "package.json");
  const manifest = readManifest(manifestPath);
  const bin = binOf(installed, manifestPath, manifest);
  if (!existsSync(bin.file)) {
    throw new Error(
      `The bin ${bin.name} points at ${bin.file}, which is not in the installed package.`,
    );
  }
  const call = `${bin.name} --version`;
  const result = spawnSync(process.execPath, [bin.file, "--version"], {
    env: { ...process.env, NO_UPDATE_NOTIFIER: "1" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: VERSION_DEADLINE_MS,
    windowsHide: true,
  });
  if (result.error !== undefined && "code" in result.error && result.error.code === "ETIMEDOUT") {
    throw new Error(`${call} did not exit within ${VERSION_DEADLINE_MS} ms; killed.`);
  }
  if (result.error !== undefined) {
    throw new Error(`${call} did not run: ${result.error.message}`, { cause: result.error });
  }
  if (result.status !== 0) {
    const ended =
      result.status === null ? `was killed by ${result.signal}` : `exited ${result.status}`;
    throw new Error(`${call} ${ended}, expected 0. stderr:\n${result.stderr}`);
  }
  const reported = VersionOutput.safeParse(jsonOrUndefined(result.stdout));
  if (!reported.success) {
    throw new Error(
      `${call} printed ${JSON.stringify(result.stdout)}, expected JSON with a string version.`,
    );
  }
  if (reported.data.version !== manifest.version) {
    throw new Error(
      `${call} reports version ${reported.data.version}, but ${manifestPath} has ${manifest.version}.`,
    );
  }
}
