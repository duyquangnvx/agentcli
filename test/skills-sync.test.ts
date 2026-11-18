import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { expect, test } from "vitest";
import {
  cliAt,
  installTo,
  type Machine,
  machine,
  npxCache,
  REGISTRY_FLAG,
  readRecord,
  scratch,
  setupCli,
  updateCli,
} from "./setup-machine.ts";

const V1 = ["skills/tracker", "skills/tracker-old"];
const V2 = ["skills/tracker", "skills/tracker-admin"];

const copyOf = (m: Machine, name: string): string => join(m.home, ".agents/skills", name);
const linkOf = (m: Machine, name: string): string => join(m.home, ".claude/skills", name);

const setUpAt = async (
  version: string,
  skills: readonly string[],
  env: Record<string, string> = {},
): Promise<Machine> => {
  const m = await machine({ installed: version, latest: version, skills });
  const r = await setupCli(m, m.globalDir).run(["setup"], { env });
  expect(r.error).toBeUndefined();
  return m;
};

test("update installs Skills the new version adds, replaces kept ones and removes dropped ones", async () => {
  const m = await setUpAt("1.0.0", V1);
  m.release("2.0.0", V2);

  const r = await updateCli(m).run(["update"]);
  expect(r.error).toBeUndefined();
  expect(existsSync(copyOf(m, "tracker-old"))).toBe(false);
  expect(existsSync(linkOf(m, "tracker-old"))).toBe(false);
  expect(await readFile(join(linkOf(m, "tracker-admin"), "SKILL.md"), "utf8")).toBe(
    "skill of 2.0.0",
  );
  expect(await readFile(join(linkOf(m, "tracker"), "SKILL.md"), "utf8")).toBe("skill of 2.0.0");
});

test("re-running setup after a version dropped a Skill removes it", async () => {
  const m = await setUpAt("1.0.0", V1);
  m.release("1.1.0", ["skills/tracker"]);

  const r = await setupCli(m, await npxCache("1.1.0", ["skills/tracker"])).run(["setup"]);
  expect(r.error).toBeUndefined();
  expect(existsSync(copyOf(m, "tracker-old"))).toBe(false);
  expect(existsSync(linkOf(m, "tracker-old"))).toBe(false);
  expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tracker"]);
});

test("update --dry-run lists the next version's adds, replacements and removals, and changes nothing", async () => {
  const m = await setUpAt("1.0.0", V1);
  m.release("2.0.0", V2);
  const skillPlan = (name: string) => ({
    name,
    from: join(m.globalDir, "skills", name),
    copy: copyOf(m, name),
    links: [linkOf(m, name)],
  });

  const r = await updateCli(m).run(["update", "--dry-run"]);
  expect(r.error).toBeUndefined();
  expect(r.data.skills).toEqual({
    add: [skillPlan("tracker-admin")],
    replace: [skillPlan("tracker")],
    remove: [{ name: "tracker-old", paths: [copyOf(m, "tracker-old"), linkOf(m, "tracker-old")] }],
  });
  expect(m.calls).toContainEqual([
    "view",
    "@acme/tool@2.0.0",
    "agentcli.skills",
    "--json",
    REGISTRY_FLAG,
  ]);
  expect(m.calls.filter((args) => args[0] === "install")).toHaveLength(1);
  expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tracker", "tracker-old"]);
  expect(await readFile(join(copyOf(m, "tracker"), "SKILL.md"), "utf8")).toBe("skill of 1.0.0");
});

test("update removes a link recorded under a CLAUDE_CONFIG_DIR that is no longer set", async () => {
  const m = await machine({ installed: "1.0.0", latest: "1.0.0", skills: V1 });
  const claude = await scratch();
  const set = await setupCli(m, m.globalDir).run(["setup"], {
    env: { CLAUDE_CONFIG_DIR: claude },
  });
  expect(set.error).toBeUndefined();
  m.release("2.0.0", V2);

  const r = await updateCli(m).run(["update"]);
  expect(r.error).toBeUndefined();
  expect(existsSync(join(claude, "skills/tracker"))).toBe(false);
  expect(existsSync(join(claude, "skills/tracker-old"))).toBe(false);
  expect(await readlink(linkOf(m, "tracker"))).toBe("../../.agents/skills/tracker");
});

test("update leaves a dropped Skill's copy changed since install, lists it as kept, and removes its link", async () => {
  const m = await setUpAt("1.0.0", V1);
  await writeFile(join(copyOf(m, "tracker-old"), "notes.md"), "my own notes");
  m.release("2.0.0", V2);

  const r = await updateCli(m).run(["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data.skills.kept).toEqual([copyOf(m, "tracker-old")]);
  expect(await readFile(join(copyOf(m, "tracker-old"), "notes.md"), "utf8")).toBe("my own notes");
  expect(existsSync(linkOf(m, "tracker-old"))).toBe(false);
  expect(await readRecord(join(m.home, ".config/tool/skills.json"))).not.toHaveProperty(
    "skills.tracker-old",
  );
});

test("update syncs Skills and rewrites the record when npm i -g already installed the latest", async () => {
  const m = await setUpAt("1.0.0", V1);
  m.release("2.0.0", V2);
  await installTo(m.globalDir, "2.0.0", { skills: V2 });

  const r = await updateCli(m).run(["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ upToDate: true });
  expect(m.calls.filter((args) => args[0] === "install")).toHaveLength(1);
  expect(existsSync(copyOf(m, "tracker-old"))).toBe(false);
  expect(await readFile(join(copyOf(m, "tracker-admin"), "SKILL.md"), "utf8")).toBe(
    "skill of 2.0.0",
  );
  expect(await readRecord(join(m.home, ".config/tool/skills.json"))).toMatchObject({
    version: "2.0.0",
  });
});

test("root --help of a global install names the recorded Skills' version until update syncs them", async () => {
  const env = { XDG_CONFIG_HOME: await scratch() };
  const m = await setUpAt("1.0.0", V1, env);
  expect((await cliAt(m, m.globalDir).run(["--help"], { env })).stdout).not.toContain(
    "Skills from",
  );
  m.release("2.0.0", V2);
  await installTo(m.globalDir, "2.0.0", { skills: V2 });

  const stale = await cliAt(m, m.globalDir).run(["--help"], { env });
  expect(stale.stdout).toContain("Skills from v1.0.0; run tool update");
  expect(stale.stderr).toBe("");
  const npx = await cliAt(m, await npxCache("2.0.0", V2)).run(["--help"], { env });
  expect(npx.stdout).not.toContain("Skills from");

  expect((await updateCli(m).run(["update"], { env })).error).toBeUndefined();
  expect((await cliAt(m, m.globalDir).run(["--help"], { env })).stdout).not.toContain(
    "Skills from",
  );
});

test("setup gives each Skill a docs link to the installed package's docs folder", async () => {
  const m = await setUpAt("1.0.0", ["skills/tracker"]);

  const docs = join(m.home, ".agents/skills/tracker/docs");
  expect(isAbsolute(await readlink(docs))).toBe(false);
  expect(await readFile(join(docs, "deploy.md"), "utf8")).toBe("# Deploy\n\ndeploy of 1.0.0");
  expect(await readFile(join(linkOf(m, "tracker"), "docs/deploy.md"), "utf8")).toBe(
    "# Deploy\n\ndeploy of 1.0.0",
  );
});

test("update fails as SKILL_CONFLICT over a recorded link repointed away from its copy, and leaves it", async () => {
  const m = await setUpAt("1.0.0", V1);
  const mine = await scratch();
  await rm(linkOf(m, "tracker"));
  await symlink(mine, linkOf(m, "tracker"), "dir");
  m.release("2.0.0", V2);

  const r = await updateCli(m).run(["update"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: linkOf(m, "tracker") });
  expect(await readlink(linkOf(m, "tracker"))).toBe(mine);
  expect(m.calls.filter((args) => args[0] === "install")).toHaveLength(1);
});

test("update leaves a dropped Skill's link repointed away from its copy, and lists it as kept", async () => {
  const m = await setUpAt("1.0.0", V1);
  const mine = await scratch();
  await rm(linkOf(m, "tracker-old"));
  await symlink(mine, linkOf(m, "tracker-old"), "dir");
  m.release("2.0.0", V2);

  const r = await updateCli(m).run(["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data.skills.kept).toEqual([linkOf(m, "tracker-old")]);
  expect(await readlink(linkOf(m, "tracker-old"))).toBe(mine);
});

test("update fails as SKILL_CONFLICT when the installed package declares a Skill over an unrecorded folder", async () => {
  let onInstall = (): void => {};
  const m = await machine({
    installed: "1.0.0",
    latest: "1.0.0",
    skills: V1,
    install: () => {
      onInstall();
      return undefined;
    },
  });
  expect((await setupCli(m, m.globalDir).run(["setup"])).error).toBeUndefined();
  m.release("2.0.0", V1);
  onInstall = () => m.release("2.0.0", V2);
  const theirs = copyOf(m, "tracker-admin");
  await mkdir(theirs, { recursive: true });
  await writeFile(join(theirs, "SKILL.md"), "someone else's admin");

  const r = await updateCli(m).run(["update"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: theirs });
  expect(await readFile(join(theirs, "SKILL.md"), "utf8")).toBe("someone else's admin");
  expect(existsSync(copyOf(m, "tracker-old"))).toBe(true);
});

test("root --help with a malformed skills.json says the record is invalid and to run setup", async () => {
  const env = { XDG_CONFIG_HOME: await scratch() };
  const m = await setUpAt("1.0.0", V1, env);
  const record = join(env.XDG_CONFIG_HOME, "tool/skills.json");
  await writeFile(record, "{ not json");

  const help = await cliAt(m, m.globalDir).run(["--help"], { env });
  expect(help.exitCode).toBe(0);
  expect(help.stdout).toContain(`Skills record at ${record} is invalid; run tool setup`);
  expect(help.stderr).toBe("");
  const setup = await setupCli(m, m.globalDir).run(["setup"], { env });
  expect(setup.error?.code).toBe("RECORD_INVALID");
});
