import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { globalSetup } from "../src/index.ts";
import {
  isInstall,
  type Machine,
  machine,
  REGISTRY_FLAG,
  readJson,
  runOn,
  SKILL,
  scratch,
} from "./machine.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, symlink: vi.fn(fs.symlink) };
});

afterEach(() => {
  vi.mocked(symlink).mockRestore();
});

const failSymlinks = (): void => {
  vi.mocked(symlink).mockRejectedValue(
    Object.assign(new Error("EPERM: operation not permitted, symlink"), { code: "EPERM" }),
  );
};

const TWO_SKILLS = ["skills/tracker", "skills/tracker-admin"];

const skillText = (dir: string): Promise<string> => readFile(join(dir, "SKILL.md"), "utf8");

const recordEarlier = async (m: Machine, name = "tool"): Promise<void> => {
  await mkdir(join(m.recordPath, ".."), { recursive: true });
  const record = {
    version: "0.9.0",
    skills: { [name]: { copy: m.copyOf(name), links: [m.linkOf(name)], hash: "0".repeat(64) } },
  };
  await writeFile(m.recordPath, JSON.stringify(record));
};

test("setup copies every declared Skill to ~/.agents/skills and links each in ~/.claude/skills", async () => {
  const m = await machine({ skills: TWO_SKILLS });
  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  for (const name of ["tracker", "tracker-admin"]) {
    expect(await skillText(m.copyOf(name))).toBe("skill of 1.1.0");
    expect(await readlink(m.linkOf(name))).toBe(`../../.agents/skills/${name}`);
  }
});

test("setup copies the Skill from the installed package, not the running one", async () => {
  const m = await machine();
  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]);
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");
});

test("setup replaces an earlier copy and an earlier link, linking .claude relatively to the copy", async () => {
  const m = await machine();
  await mkdir(m.copyOf("tool"), { recursive: true });
  await writeFile(join(m.copyOf("tool"), "stale.md"), "from 0.9.0");
  await mkdir(join(m.linkOf("tool"), ".."), { recursive: true });
  await symlink(m.copyOf("tool"), m.linkOf("tool"), "dir");
  await recordEarlier(m);

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect(existsSync(join(m.copyOf("tool"), "stale.md"))).toBe(false);
  expect(await readlink(m.linkOf("tool"))).toBe("../../.agents/skills/tool");
  expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.1.0");
});

test("setup copies the Skill into a link folder where a symlink cannot be made", async () => {
  const m = await machine();
  failSymlinks();
  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect((await lstat(m.linkOf("tool"))).isDirectory()).toBe(true);
  expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.1.0");
});

test("setup --dry-run from an older version lists the latest's Skills, read from the registry", async () => {
  const m = await machine({ skills: TWO_SKILLS });
  const running = await m.npxCache({ version: "1.0.0", skills: [SKILL] });
  const r = await runOn(m, ["setup", "--dry-run"], {}, running);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({
    skills: { add: [{ name: "tracker" }, { name: "tracker-admin" }] },
  });
  expect(m.calls).toContainEqual([
    "view",
    "-g",
    "@acme/tool@1.1.0",
    "agentcli",
    "--json",
    REGISTRY_FLAG,
  ]);
});

test("setup records the installed version and every copy and link it wrote in skills.json", async () => {
  const m = await machine({ skills: TWO_SKILLS });
  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  const hash = expect.stringMatching(/^[0-9a-f]{64}$/);
  expect(await readJson(m.recordPath)).toEqual({
    version: "1.1.0",
    skills: {
      tracker: { copy: m.copyOf("tracker"), links: [m.linkOf("tracker")], hash },
      "tracker-admin": {
        copy: m.copyOf("tracker-admin"),
        links: [m.linkOf("tracker-admin")],
        hash,
      },
    },
  });
});

test("setup writes skills.json under XDG_CONFIG_HOME when it is set", async () => {
  const m = await machine();
  const config = await scratch();
  const env = { HOME: m.home, XDG_CONFIG_HOME: config };
  const r = await runOn(m, ["setup"], {}, await m.npxCache(), env);
  expect(r.error).toBeUndefined();
  expect(await readJson(join(config, "tool/skills.json"))).toMatchObject({ version: "1.1.0" });
  expect(existsSync(join(m.home, ".config"))).toBe(false);
});

test("setup writes skills.json under HOME's .config when XDG_CONFIG_HOME is unset", async () => {
  const m = await machine();
  const r = await runOn(m, ["setup"], {}, await m.npxCache(), { HOME: m.home });
  expect(r.error).toBeUndefined();
  expect(await readJson(m.recordPath)).toMatchObject({ version: "1.1.0" });
});

test("setup links each Skill under CLAUDE_CONFIG_DIR when it is set, and records that link", async () => {
  const m = await machine();
  const claude = await scratch();
  const env = { ...m.env, CLAUDE_CONFIG_DIR: claude };
  const r = await runOn(m, ["setup"], {}, await m.npxCache(), env);
  expect(r.error).toBeUndefined();
  const link = join(claude, "skills/tool");
  expect(await skillText(link)).toBe("skill of 1.1.0");
  expect(existsSync(join(m.home, ".claude"))).toBe(false);
  expect(await readJson(m.recordPath)).toMatchObject({ skills: { tool: { links: [link] } } });
});

test("setup links each Skill in every folder of globalSetup's links, ~/ meaning HOME", async () => {
  const m = await machine();
  const elsewhere = await scratch();
  const links = ["~/.harness/skills", elsewhere];
  const r = await runOn(m, ["setup"], { links }, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect(await readlink(join(m.home, ".harness/skills/tool"))).toBe("../../.agents/skills/tool");
  expect(await skillText(join(elsewhere, "tool"))).toBe("skill of 1.1.0");
  expect(existsSync(join(m.home, ".claude"))).toBe(false);
});

test("globalSetup refuses a links folder that is neither absolute nor under ~/", () => {
  expect(() => globalSetup({ links: ["skills", "~/ok"] })).toThrow(
    `globalSetup's links must be absolute or start with ~/, not "skills".`,
  );
});

test("setup --help and update --help list CLAUDE_CONFIG_DIR", async () => {
  const m = await machine();
  for (const command of ["setup", "update"]) {
    expect((await runOn(m, [command, "--help"])).stdout).toContain("CLAUDE_CONFIG_DIR");
  }
});

test("setup of a CLI without Skills installs it and records skills: {}", async () => {
  const m = await machine({ skills: [] });
  const running = await m.npxCache();
  const dry = await runOn(m, ["setup", "--dry-run"], {}, running);
  expect(dry.data).toMatchObject({ skills: { add: [], replace: [], remove: [], kept: [] } });
  const r = await runOn(m, ["setup"], {}, running);
  expect(r.error).toBeUndefined();
  expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]);
  expect(await readdir(m.home)).toEqual([".config"]);
  expect(await readJson(m.recordPath)).toEqual({ version: "1.1.0", skills: {} });
});

test("setup from a package that does not ship its Skill keeps the Skill in place and fails as SKILL_MISSING", async () => {
  const m = await machine({ ships: false });
  await mkdir(m.copyOf("tool"), { recursive: true });
  await writeFile(join(m.copyOf("tool"), "SKILL.md"), "skill of 0.9.0");
  await recordEarlier(m);

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("SKILL_MISSING");
  expect(r.error?.message).toContain(join(m.packageDir, SKILL, "SKILL.md"));
  expect(r.error?.hint).toContain("files");
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 0.9.0");
});

test("setup with Skill issues fails as SKILL_INVALID, listing them, and installs nothing", async () => {
  const m = await machine();
  const running = await m.npxCache();
  await writeFile(join(running, "skills/tool/docs"), "");

  const r = await runOn(m, ["setup"], {}, running);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("SKILL_INVALID");
  expect(r.error?.details).toEqual({
    issues: [
      `Skill "skills/tool" holds a docs folder; put docs in the folder agentcli.docs declares.`,
    ],
  });
  expect(m.calls).toEqual([]);
});

test("setup over an unrecorded ~/.agents/skills copy fails as SKILL_CONFLICT and installs nothing", async () => {
  const m = await machine({ skills: TWO_SKILLS });
  const copy = m.copyOf("tracker");
  await mkdir(copy, { recursive: true });
  await writeFile(join(copy, "SKILL.md"), "someone else's tracker");

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: copy });
  expect(r.error?.hint).toBe(
    `remove \`${copy}\` if it is an older copy of this Skill, then re-run \`tool setup\``,
  );
  expect(await skillText(copy)).toBe("someone else's tracker");
  expect(m.calls.some(isInstall)).toBe(false);
  expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tracker"]);
  expect(existsSync(join(m.home, ".claude"))).toBe(false);
});

test("setup over an unrecorded ~/.claude/skills entry, with no copy in the way, fails as SKILL_CONFLICT", async () => {
  const m = await machine({ skills: TWO_SKILLS });
  const link = m.linkOf("tracker");
  await mkdir(link, { recursive: true });
  await writeFile(join(link, "SKILL.md"), "someone else's tracker");

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: link });
  expect(await skillText(link)).toBe("someone else's tracker");
  expect(m.calls.some(isInstall)).toBe(false);
  expect(existsSync(join(m.home, ".agents"))).toBe(false);
});

test("setup fails as SKILL_CONFLICT when the installed package declares a Skill over an unrecorded folder", async () => {
  const m = await machine({
    answer: (args) => {
      if (isInstall(args)) m.release("1.1.0", TWO_SKILLS);
      return undefined;
    },
  });
  const theirs = m.copyOf("tracker");
  await mkdir(theirs, { recursive: true });
  await writeFile(join(theirs, "SKILL.md"), "someone else's tracker");

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: theirs });
  expect(m.calls.some(isInstall)).toBe(true);
  expect(await skillText(theirs)).toBe("someone else's tracker");
  expect(existsSync(join(m.home, ".claude"))).toBe(false);
});

const NO_SKILL_CHANGES = { add: [], replace: [], remove: [], kept: [] };

test("update recopies a Skill already at its target from the newly installed package", async () => {
  const m = await machine();
  const copy = m.copyOf("tool");
  const link = m.linkOf("tool");
  await mkdir(copy, { recursive: true });
  await writeFile(join(copy, "SKILL.md"), "skill of 0.9.0");
  await writeFile(join(copy, "stale.md"), "from 0.9.0");
  await mkdir(join(link, ".."), { recursive: true });
  await symlink("../../.agents/skills/tool", link);
  await recordEarlier(m);

  const dry = await runOn(m, ["update", "--dry-run"]);
  expect(dry.data).toMatchObject({
    skills: {
      ...NO_SKILL_CHANGES,
      replace: [{ name: "tool", from: join(m.packageDir, SKILL), copy, links: [link] }],
    },
  });
  expect(await skillText(copy)).toBe("skill of 0.9.0");

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(await skillText(copy)).toBe("skill of 1.1.0");
  expect(await skillText(link)).toBe("skill of 1.1.0");
  expect(existsSync(join(copy, "stale.md"))).toBe(false);
});

test("update without skills.json installs the CLI and touches no Skill folder", async () => {
  const m = await machine();
  const copy = m.copyOf("tool");
  await mkdir(copy, { recursive: true });
  await writeFile(join(copy, "SKILL.md"), "someone else's tool");

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: NO_SKILL_CHANGES });
  expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]);
  expect(await skillText(copy)).toBe("someone else's tool");
  expect(await readdir(m.home)).toEqual([".agents"]);
});

const V1 = ["skills/tracker", "skills/tracker-old"];
const V2 = ["skills/tracker", "skills/tracker-admin"];

const setUpAt = async (
  version: string,
  skills: readonly string[],
  env: Readonly<Record<string, string>> = {},
): Promise<Machine> => {
  const m = await machine({ installed: version, latest: version, skills });
  const r = await runOn(m, ["setup"], {}, m.packageDir, { ...m.env, ...env });
  expect(r.error).toBeUndefined();
  return m;
};

test("update installs Skills the new version adds, replaces kept ones and removes dropped ones", async () => {
  const m = await setUpAt("1.0.0", V1);
  m.release("2.0.0", V2);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({
    skills: {
      add: [{ name: "tracker-admin" }],
      replace: [{ name: "tracker" }],
      remove: [{ name: "tracker-old", paths: [m.copyOf("tracker-old"), m.linkOf("tracker-old")] }],
      kept: [],
    },
  });
  expect(existsSync(m.copyOf("tracker-old"))).toBe(false);
  expect(existsSync(m.linkOf("tracker-old"))).toBe(false);
  expect(await skillText(m.linkOf("tracker-admin"))).toBe("skill of 2.0.0");
  expect(await skillText(m.linkOf("tracker"))).toBe("skill of 2.0.0");
  expect(await readJson(m.recordPath)).toMatchObject({ version: "2.0.0" });
});

test("re-running setup after a version dropped a Skill removes it", async () => {
  const m = await setUpAt("1.0.0", V1);
  m.release("1.1.0", ["skills/tracker"]);

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect(existsSync(m.copyOf("tracker-old"))).toBe(false);
  expect(existsSync(m.linkOf("tracker-old"))).toBe(false);
  expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tracker"]);
});

test("update --dry-run lists the next version's adds, replacements and removals, and changes nothing", async () => {
  const m = await setUpAt("1.0.0", V1);
  m.release("2.0.0", V2);
  const place = (name: string) => ({
    name,
    from: join(m.packageDir, "skills", name),
    copy: m.copyOf(name),
    links: [m.linkOf(name)],
  });

  const r = await runOn(m, ["update", "--dry-run"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({
    skills: {
      add: [place("tracker-admin")],
      replace: [place("tracker")],
      remove: [{ name: "tracker-old", paths: [m.copyOf("tracker-old"), m.linkOf("tracker-old")] }],
      kept: [],
    },
  });
  expect(m.calls).toContainEqual([
    "view",
    "-g",
    "@acme/tool@2.0.0",
    "agentcli",
    "--json",
    REGISTRY_FLAG,
  ]);
  expect(m.calls.filter(isInstall)).toHaveLength(1);
  expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tracker", "tracker-old"]);
  expect(await skillText(m.copyOf("tracker"))).toBe("skill of 1.0.0");
  expect(await readJson(m.recordPath)).toMatchObject({ version: "1.0.0" });
});

test("update removes a link recorded under a CLAUDE_CONFIG_DIR that is no longer set", async () => {
  const claude = await scratch();
  const m = await setUpAt("1.0.0", V1, { CLAUDE_CONFIG_DIR: claude });
  m.release("2.0.0", V2);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(existsSync(join(claude, "skills/tracker"))).toBe(false);
  expect(existsSync(join(claude, "skills/tracker-old"))).toBe(false);
  expect(await readlink(m.linkOf("tracker"))).toBe("../../.agents/skills/tracker");
});

test("update leaves a dropped Skill's copy that changed since install, lists it as kept, and removes its link", async () => {
  const m = await setUpAt("1.0.0", V1);
  await writeFile(join(m.copyOf("tracker-old"), "notes.md"), "my own notes");
  m.release("2.0.0", V2);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { kept: [m.copyOf("tracker-old")] } });
  expect(await readFile(join(m.copyOf("tracker-old"), "notes.md"), "utf8")).toBe("my own notes");
  expect(existsSync(m.linkOf("tracker-old"))).toBe(false);
  expect(await readJson(m.recordPath)).not.toHaveProperty(["skills", "tracker-old"]);
});

test("update syncs Skills and rewrites the record when npm i -g already installed the latest", async () => {
  const m = await setUpAt("1.0.0", V1);
  m.release("2.0.0", V2);
  await m.installTo(m.packageDir, { version: "2.0.0", skills: V2 });

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ upToDate: true, skills: { add: [{ name: "tracker-admin" }] } });
  expect(m.calls.filter(isInstall)).toHaveLength(1);
  expect(existsSync(m.copyOf("tracker-old"))).toBe(false);
  expect(await skillText(m.copyOf("tracker-admin"))).toBe("skill of 2.0.0");
  expect(await readJson(m.recordPath)).toMatchObject({ version: "2.0.0" });

  const again = await runOn(m, ["update"]);
  expect(again.data).toMatchObject({ upToDate: true, skills: NO_SKILL_CHANGES });
});

test("update fails as SKILL_CONFLICT over a recorded link repointed away from its copy, and leaves it", async () => {
  const m = await setUpAt("1.0.0", V1);
  const mine = await scratch();
  await rm(m.linkOf("tracker"));
  await symlink(mine, m.linkOf("tracker"), "dir");
  m.release("2.0.0", V2);

  const r = await runOn(m, ["update"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: m.linkOf("tracker") });
  expect(await readlink(m.linkOf("tracker"))).toBe(mine);
  expect(m.calls.filter(isInstall)).toHaveLength(1);
});

test("update leaves a dropped Skill's link that was repointed away from its copy, and lists it as kept", async () => {
  const m = await setUpAt("1.0.0", V1);
  const mine = await scratch();
  await rm(m.linkOf("tracker-old"));
  await symlink(mine, m.linkOf("tracker-old"), "dir");
  m.release("2.0.0", V2);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { kept: [m.linkOf("tracker-old")] } });
  expect(await readlink(m.linkOf("tracker-old"))).toBe(mine);
});

test("update fails as SKILL_CONFLICT when the installed package declares a Skill over an unrecorded folder", async () => {
  let onInstall = (): void => undefined;
  const m = await machine({
    installed: "1.0.0",
    latest: "1.0.0",
    skills: V1,
    answer: (args) => {
      if (isInstall(args)) onInstall();
      return undefined;
    },
  });
  expect((await runOn(m, ["setup"])).error).toBeUndefined();
  m.release("2.0.0", V1);
  onInstall = () => m.release("2.0.0", V2);
  const theirs = m.copyOf("tracker-admin");
  await mkdir(theirs, { recursive: true });
  await writeFile(join(theirs, "SKILL.md"), "someone else's admin");

  const r = await runOn(m, ["update"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: theirs });
  expect(m.calls.filter(isInstall)).toHaveLength(2);
  expect(await skillText(theirs)).toBe("someone else's admin");
  expect(existsSync(m.copyOf("tracker-old"))).toBe(true);
});

test.each([
  ["setup", "not json"],
  ["update", JSON.stringify({ version: "1.0.0", skills: [] })],
])(
  "%s over a malformed skills.json fails as RECORD_INVALID naming the file",
  async (command, text) => {
    const m = await machine();
    await mkdir(join(m.recordPath, ".."), { recursive: true });
    await writeFile(m.recordPath, text);

    const r = await runOn(m, [command]);
    expect(r.exitCode).toBe(1);
    expect(r.error?.code).toBe("RECORD_INVALID");
    expect(r.error?.details).toEqual({ path: m.recordPath });
    expect(r.error?.hint).toBe(
      `remove \`${m.recordPath}\` and the Skill folders it lists, then re-run \`tool setup\``,
    );
    expect(m.calls.some(isInstall)).toBe(false);
  },
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a Skill folder update may not write fails as WRITE_DENIED naming the path",
  async () => {
    const m = await machine();
    const skills = join(m.home, ".agents/skills");
    await mkdir(m.copyOf("tool"), { recursive: true });
    await recordEarlier(m);
    await chmod(skills, 0o555);
    try {
      const r = await runOn(m, ["update"]);
      expect(r.exitCode).toBe(5);
      expect(r.error?.code).toBe("WRITE_DENIED");
      expect(r.error?.hint).toContain(m.copyOf("tool"));
    } finally {
      await chmod(skills, 0o755);
    }
  },
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "setup re-run after a link folder denied its write succeeds over the copies the failed run wrote",
  async () => {
    const m = await machine({ skills: TWO_SKILLS });
    const links = join(m.home, ".claude/skills");
    await mkdir(links, { recursive: true });
    await chmod(links, 0o555);
    try {
      const failed = await runOn(m, ["setup"], {}, await m.npxCache());
      expect(failed.error?.code).toBe("WRITE_DENIED");
      expect(existsSync(m.copyOf("tracker"))).toBe(true);
    } finally {
      await chmod(links, 0o755);
    }

    const r = await runOn(m, ["setup"], {}, await m.npxCache());
    expect(r.error).toBeUndefined();
    expect(await readlink(m.linkOf("tracker-admin"))).toBe("../../.agents/skills/tracker-admin");
  },
);
