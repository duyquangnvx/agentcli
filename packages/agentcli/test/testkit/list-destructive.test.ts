import { mkdir, symlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect } from "vitest";

import { checkConformance } from "../../src/testkit/index.ts";
import { SPAWN_TEST_MS, test } from "./fake.ts";

test(
  "destructive-guard runs the example in the temporary folder without the caller's env",
  async ({ at }) => {
    const { ran, failures } = await checkConformance({
      command: await at.fake('out("{}")'),
      env: { FAKE_TOKEN: "secret" },
      cwd: at.dir,
    });
    expect(failures).toEqual([]);
    expect(ran).toContain("destructive-guard");
    const wipes = (await at.calls()).filter((c) => c.argv[0] === "wipe");
    const guard = wipes.filter((c) => !c.argv.includes("--dry-run"));
    expect(guard.map((c) => [c.argv, c.env.FAKE_TOKEN, basename(c.cwd)])).toEqual([
      [["wipe", "x"], undefined, basename(guard[0]?.env.HOME ?? "")],
    ]);
    expect(wipes.find((c) => c.argv.includes("--dry-run"))).toMatchObject({
      env: { FAKE_TOKEN: "secret" },
      cwd: at.dir,
    });
  },
  SPAWN_TEST_MS,
);

const quotingCli = fileURLToPath(new URL("./fixtures/quoting-cli.ts", import.meta.url));

test(
  "a next.command and a dryRun.command the kernel quotes parse back to their command",
  async () => {
    const { ran, failures } = await checkConformance({
      command: [process.execPath, "--conditions=source", quotingCli],
    });
    expect(failures).toEqual([]);
    expect(ran).toEqual(expect.arrayContaining(["list-limit", "destructive-guard"]));
  },
  SPAWN_TEST_MS,
);

test(
  "destructive-guard's call keeps the PATH every other call uses",
  async ({ at }) => {
    const bin = join(at.dir, "bin");
    await mkdir(bin);
    await symlink(process.execPath, join(bin, "testkit-node"));
    const [, script = ""] = await at.fake('out("{}")');
    const { failures } = await checkConformance({
      command: ["testkit-node", script],
      env: { PATH: `${bin}:${process.env.PATH ?? ""}` },
    });
    expect(failures).toEqual([]);
    const guard = (await at.calls()).filter((c) => c.argv.join(" ") === "wipe x");
    expect(guard.map((c) => c.env.PATH)).toEqual([`${bin}:${process.env.PATH ?? ""}`]);
  },
  SPAWN_TEST_MS,
);
