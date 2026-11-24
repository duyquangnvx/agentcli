import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { expect } from "vitest";

import { checkConformance } from "../../src/testkit/index.ts";
import { SPAWN_TEST_MS, test } from "./fake.ts";

test(
  "a binary found through a relative PATH in cwd runs in every call, the guard's in the temporary folder too",
  async ({ at }) => {
    const [, script = ""] = await at.fake('out("{}")');
    await mkdir(join(at.dir, "bin"));
    const bin = join(at.dir, "bin", "fake");
    await writeFile(
      bin,
      `#!${process.execPath}\nimport(${JSON.stringify(pathToFileURL(script).href)});\n`,
    );
    await chmod(bin, 0o755);
    const { failures } = await checkConformance({
      command: ["fake"],
      cwd: at.dir,
      env: { PATH: `./bin:${process.env.PATH ?? ""}` },
    });
    expect(failures).toEqual([]);
    expect((await at.calls()).filter((c) => c.argv[0] === "wipe" && c.argv.length === 2)).toEqual([
      expect.objectContaining({ argv: ["wipe", "x"] }),
    ]);
  },
  SPAWN_TEST_MS,
);

test(
  "a caller's PWD, OLDPWD and SHLVL reach the calls that start through /bin/sh unchanged",
  async ({ at }) => {
    const given = { PWD: "/caller/pwd", OLDPWD: "/caller/old", SHLVL: "7" };
    const dryRunLine = `if (argv[0] === "make") err(${JSON.stringify(JSON.stringify({ dryRun: { command: "fake make" } }))});`;
    const { failures } = await checkConformance({
      command: await at.fake(`${dryRunLine} out("{}");`),
      env: given,
    });
    expect(failures).toEqual([]);
    const calls = (await at.calls()).filter((c) => c.env.PWD !== undefined);
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      expect({ PWD: c.env.PWD, OLDPWD: c.env.OLDPWD, SHLVL: c.env.SHLVL }).toEqual(given);
    }
  },
  SPAWN_TEST_MS,
);
