import { mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { beforeEach, expect, test } from "vitest";

import { realpathLoose } from "../../src/setup/paths.ts";
import { scratch } from "./machine.ts";

const SYMLINK_HOPS_MAX = 40;

// oxlint-disable-next-line vitest/no-disabled-tests -- Windows resolves ".." in a symlink's target before following the links in it, and making symlinks there needs a privilege.
const testWithPhysicalSymlinks = test.skipIf(process.platform === "win32");

let base = "";
let real = "";

beforeEach(async () => {
  base = await realpath(await scratch());
  real = join(base, "real");
  await mkdir(real);
  await symlink(real, join(base, "jump"));
  await writeFile(join(base, "file"), "a file");
});

testWithPhysicalSymlinks.each([
  ["missing/../jump", () => real],
  ["file/../jump", () => real],
  ["jump/missing/../../jump/x", () => join(real, "x")],
  ["missing/deeper/../../jump", () => real],
  ["jump/missing/sub", () => join(real, "missing", "sub")],
])("realpathLoose gives %s as GNU realpath -m does", async (path, expected) => {
  expect(await realpathLoose(`${base}/${path}`)).toBe(expected());
});

testWithPhysicalSymlinks(
  "realpathLoose follows a symlink to a missing folder, then a .. physically",
  async () => {
    await symlink(join(real, "extra"), join(base, "redirect"));
    await symlink("redirect/../missing", join(base, "skills"));
    expect(await realpathLoose(join(base, "skills"))).toBe(join(real, "missing"));
    expect(await realpathLoose(join(base, "skills", "sub"))).toBe(join(real, "missing", "sub"));
  },
);

testWithPhysicalSymlinks("realpathLoose refuses a symlink loop past a missing folder", async () => {
  await symlink("loop", join(base, "loop"));
  await expect(realpathLoose(`${base}/missing/../loop`)).rejects.toMatchObject({ code: "ELOOP" });
});

const chainOf = async (links: number): Promise<string> => {
  for (let i = 1; i <= links; i += 1) {
    await symlink(i === links ? real : `chain-${i + 1}`, join(base, `chain-${i}`));
  }
  return join(base, "chain-1");
};

testWithPhysicalSymlinks(
  `realpathLoose follows a chain of ${SYMLINK_HOPS_MAX} symlinks`,
  async () => {
    expect(await realpathLoose(await chainOf(SYMLINK_HOPS_MAX))).toBe(real);
  },
);

testWithPhysicalSymlinks(
  `realpathLoose refuses a chain of more than ${SYMLINK_HOPS_MAX} symlinks, though it ends`,
  async () => {
    await expect(realpathLoose(await chainOf(SYMLINK_HOPS_MAX + 1))).rejects.toMatchObject({
      code: "ELOOP",
      message: expect.stringContaining(`More than ${SYMLINK_HOPS_MAX} symlinks`),
    });
  },
);
