import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import { z } from "zod";

import { errnoOf } from "../internal/guards.ts";
import { jsonOrUndefined } from "../internal/json.ts";
import { type Manifest, type ManifestRead, readManifest, unscoped } from "../internal/manifest.ts";
import { messageOf } from "../internal/message.ts";

const VERSION_DEADLINE_MS = 30_000;

const VersionOutput = z.object({ version: z.string() });

interface Bin {
  readonly name: string;
  readonly file: string;
}

type Named = Manifest & { readonly name: string };

const notAPackage = (path: string, issues: readonly string[]): Error =>
  new Error(`${path} is not a package.json with a name, a version and a bin: ${issues.join(" ")}`);

function readOrThrow(installed: string): ManifestRead {
  try {
    return readManifest(installed);
  } catch (error) {
    throw new Error(`Cannot read ${join(installed, "package.json")}: ${messageOf(error)}`, {
      cause: error,
    });
  }
}

function manifestIn(installed: string): Named {
  const read = readOrThrow(installed);
  if (read.kind === "invalid") throw notAPackage(join(installed, "package.json"), read.issues);
  const { manifest } = read;
  if (manifest.name === null) throw notAPackage(manifest.path, ['It has no "name".']);
  return { ...manifest, name: manifest.name };
}

function binOf(installed: string, { path, name, bin }: Named): Bin {
  const own = unscoped(name);
  const bins = [...bin];
  const picked =
    bins.find(([binName]) => binName === own) ?? (bins.length === 1 ? bins[0] : undefined);
  if (picked !== undefined) return { name: picked[0], file: resolve(installed, picked[1]) };
  if (bins.length === 0) throw new Error(`${path} declares no bin, so there is no CLI to start.`);
  const names = bins.map(([binName]) => binName).join(", ");
  throw new Error(
    `${path} declares the bins ${names} and none is named ${own}, so it is unclear which one to check.`,
  );
}

/**
 * Checks a CLI installed from its tarball: the bin named after the package without its scope, else its only bin, starts with `--version` under this Node, the Update Check silenced, and reports the installed `package.json`'s version.
 * Throws an `Error` naming what is wrong.
 */
export function checkInstall(installed: string): void {
  const manifest = manifestIn(installed);
  const manifestPath = manifest.path;
  const bin = binOf(installed, manifest);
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
  if (errnoOf(result.error) === "ETIMEDOUT") {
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
