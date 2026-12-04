import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import { tempDir } from "../../../../scripts/temp-dir.ts";
import { checkInstall } from "../../src/testkit/index.ts";

type Bin = string | Readonly<Record<string, string>>;

interface Installed {
  readonly name?: string;
  readonly version?: string;
  readonly bin?: Bin;
  readonly files?: Readonly<Record<string, string>>;
}

const VERSION = "1.2.3";

const printsVersion = (version: string): string =>
  `process.stdout.write(JSON.stringify({ version: ${JSON.stringify(version)}, docs: null, changelog: null, latest: null, upToDate: null }) + "\\n");`;

const install = async ({
  name = "@acme/notes",
  version = VERSION,
  bin = { notes: "bin/notes.mjs" },
  files = { "bin/notes.mjs": printsVersion(VERSION) },
}: Installed = {}): Promise<string> => {
  const dir = await tempDir("check-install-");
  await writeFile(join(dir, "package.json"), JSON.stringify({ name, version, bin }));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  return dir;
};

describe("checkInstall", () => {
  test("passes when the bin named after the package reports the installed version", async () => {
    expect(checkInstall(await install())).toBeUndefined();
  });

  test("takes the only bin when none is named after the package", async () => {
    const dir = await install({
      bin: { nt: "cli.mjs" },
      files: { "cli.mjs": printsVersion(VERSION) },
    });
    expect(checkInstall(dir)).toBeUndefined();
  });

  test("takes a bin given as a path as the package's own", async () => {
    const dir = await install({ bin: "cli.mjs", files: { "cli.mjs": printsVersion(VERSION) } });
    expect(checkInstall(dir)).toBeUndefined();
  });

  test("picks the bin named after the package without its scope among several", async () => {
    const dir = await install({
      bin: { other: "other.mjs", notes: "notes.mjs" },
      files: { "other.mjs": "process.exit(1);", "notes.mjs": printsVersion(VERSION) },
    });
    expect(checkInstall(dir)).toBeUndefined();
  });

  test("runs the bin with the Update Check silenced", async () => {
    const dir = await install({
      files: {
        "bin/notes.mjs": `if (process.env.NO_UPDATE_NOTIFIER !== "1") { process.stderr.write("the Update Check is on\\n"); process.exit(1); }\n${printsVersion(VERSION)}`,
      },
    });
    expect(checkInstall(dir)).toBeUndefined();
  });

  test("throws when the bin reports another version", async () => {
    const dir = await install({ files: { "bin/notes.mjs": printsVersion("1.2.2") } });
    expect(() => checkInstall(dir)).toThrow(
      `notes --version reports version 1.2.2, but ${join(dir, "package.json")} has 1.2.3.`,
    );
  });

  test("throws when the package declares no bin", async () => {
    const dir = await install({ bin: {} });
    expect(() => checkInstall(dir)).toThrow(
      `${join(dir, "package.json")} declares no bin, so there is no CLI to start.`,
    );
  });

  test("throws when the bin's file is missing", async () => {
    const dir = await install({ files: {} });
    expect(() => checkInstall(dir)).toThrow(
      `The bin notes points at ${join(dir, "bin", "notes.mjs")}, which is not in the installed package.`,
    );
  });

  test("throws when several bins are declared and none is named after the package", async () => {
    const dir = await install({ bin: { a: "a.mjs", b: "b.mjs" } });
    expect(() => checkInstall(dir)).toThrow(
      `${join(dir, "package.json")} declares the bins a, b and none is named notes, so it is unclear which one to check.`,
    );
  });

  test("throws with the bin's stderr when it fails to start", async () => {
    const dir = await install({
      files: { "bin/notes.mjs": 'process.stderr.write("boom\\n"); process.exit(3);' },
    });
    expect(() => checkInstall(dir)).toThrow("notes --version exited 3, expected 0. stderr:\nboom");
  });

  test("throws when the bin's stdout is not the version's JSON", async () => {
    const dir = await install({ files: { "bin/notes.mjs": 'process.stdout.write("1.2.3\\n");' } });
    expect(() => checkInstall(dir)).toThrow(
      'notes --version printed "1.2.3\\n", expected JSON with a string version.',
    );
  });

  test("throws when the installed package.json is missing or lacks a version", async () => {
    const dir = await tempDir("check-install-");
    expect(() => checkInstall(dir)).toThrow(`Cannot read ${join(dir, "package.json")}`);
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "notes", bin: "cli.mjs" }));
    expect(() => checkInstall(dir)).toThrow(`${join(dir, "package.json")} is not a package.json`);
  });
});
