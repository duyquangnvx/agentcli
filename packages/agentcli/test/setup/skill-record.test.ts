import { lstat, mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { expect, test } from "vitest";

import { replace } from "../../src/index.ts";
import { npm } from "../../src/setup/index.ts";
import {
  cliOf,
  heldWhile,
  isInstall,
  machine,
  readJson,
  runOn,
  SKILL,
  setUpAt,
} from "./machine.ts";

test.each([
  ["setup", "not json"],
  ["update", JSON.stringify({ version: "1.0.0", skills: [] })],
  [
    "update",
    JSON.stringify({
      version: "1.0.0",
      skills: { tool: { copy: "tool", hash: "0".repeat(64), links: [] } },
    }),
  ],
  [
    "update",
    JSON.stringify({
      version: "1.0.0",
      skills: { tool: { copy: "/home/op/.agents/skills/tool", hash: "x", links: [] } },
    }),
  ],
])("%s over skills.json %s fails as RECORD_INVALID naming the file", async (command, text) => {
  const m = await machine();
  await mkdir(join(m.recordPath, ".."), { recursive: true });
  await writeFile(m.recordPath, text);

  const r = await runOn(m, [command]);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("RECORD_INVALID");
  expect(r.error?.details).toEqual({ path: m.recordPath });
  expect(r.error?.hint).toContain(`inspect \`${m.recordPath}\``);
  expect(r.error?.hint).not.toMatch(/remove|delete/);
  expect(m.calls.some(isInstall)).toBe(false);
});

test("a record whose link lies outside any folder named after its Skill is RECORD_INVALID", async () => {
  const m = await machine();
  await mkdir(join(m.recordPath, ".."), { recursive: true });
  const record = {
    version: "1.0.0",
    skills: {
      tool: {
        copy: m.copyOf("tool"),
        hash: "0".repeat(64),
        links: [{ path: join(m.home, "Documents"), hash: null }],
      },
    },
  };
  await writeFile(m.recordPath, JSON.stringify(record));
  const r = await runOn(m, ["setup"]);
  expect(r.error?.code).toBe("RECORD_INVALID");
});

test("setup replaces a skills.json symlink with the record, leaving the file it pointed at", async () => {
  const m = await machine();
  const elsewhere = join(m.root, "elsewhere.json");
  const text = JSON.stringify({ version: "0.9.0", skills: {} });
  await writeFile(elsewhere, text);
  await mkdir(join(m.recordPath, ".."), { recursive: true });
  await symlink(elsewhere, m.recordPath);

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect((await lstat(m.recordPath)).isSymbolicLink()).toBe(false);
  expect(await readFile(elsewhere, "utf8")).toBe(text);
  expect(await readJson(m.recordPath)).toMatchObject({ version: "1.1.0" });
});

test("update records the version it installed while another call holds skills.json open", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  m.release("1.1.0", [SKILL]);
  const r = await heldWhile(m.recordPath, () => runOn(m, ["update"]));
  expect(r.error).toBeUndefined();
  expect(await readJson(m.recordPath)).toMatchObject({ version: "1.1.0" });
  expect((await readdir(dirname(m.recordPath))).filter((name) => name.endsWith(".tmp"))).toEqual(
    [],
  );
});

test("root --help says nothing about Skills, whatever skills.json holds", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  m.release("2.0.0", [SKILL]);
  await m.installTo(m.packageDir, { version: "2.0.0", skills: [SKILL] });
  const old = await runOn(m, ["--help"]);
  expect(old.exitCode).toBe(0);
  expect(old.stdout).not.toMatch(/Skills? from|skills\.json/);
  await writeFile(m.recordPath, "{ not json");
  const malformed = await runOn(m, ["--help"]);
  expect(malformed.exitCode).toBe(0);
  expect(malformed.stdout).not.toMatch(/Skills? from|skills\.json/);
  expect(malformed.stderr).toBe("");
});

test("setup reads a relative HOME from the call's working folder, for the copy, the link and the record alike", async () => {
  const m = await machine({ skills: [SKILL] });
  const r = await cliOf(m).run(["setup"], {
    env: { HOME: basename(m.home) },
    cwd: dirname(m.home),
    resources: [replace(npm, m.npm)],
  });
  expect(r.error).toBeUndefined();
  expect(await readJson(m.recordPath)).toMatchObject({
    skills: { tool: { copy: m.copyOf("tool"), links: [{ path: m.linkOf("tool") }] } },
  });
});

test("under cli.run with no HOME, setup fails INTERNAL saying to pass HOME, before npm installs anything", async () => {
  const m = await machine({ skills: [SKILL] });
  const r = await cliOf(m).run(["setup"], { env: {}, resources: [replace(npm, m.npm)] });
  expect(r.error?.code).toBe("INTERNAL");
  expect(r.error?.message).toMatch(/HOME/);
  expect(m.calls.some(isInstall)).toBe(false);
});
