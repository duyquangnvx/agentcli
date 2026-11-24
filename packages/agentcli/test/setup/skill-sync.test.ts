import { existsSync } from "node:fs";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import { replace } from "../../src/index.ts";
import { globalSetup, npm } from "../../src/setup/index.ts";
import {
  cliOf,
  HASH,
  isGone,
  isInstall,
  machine,
  REGISTRY_FLAG,
  readJson,
  runOn,
  SKILL,
  scratch,
  setUpAt,
  skillText,
  theirFolder,
} from "./machine.ts";

const MODES_DENY_ACCESS = process.platform !== "win32" && process.getuid?.() !== 0;
// oxlint-disable-next-line vitest/no-disabled-tests, vitest/valid-title -- file modes are POSIX-only: Node's chmod cannot deny access on Windows (https://nodejs.org/api/fs.html#file-modes), and they do not bind root; valid-title reads runIf's condition as a title.
const testWithFileModes = test.runIf(MODES_DENY_ACCESS);

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, symlink: vi.fn(fs.symlink), rename: vi.fn(fs.rename), cp: vi.fn(fs.cp) };
});

afterEach(() => {
  vi.mocked(symlink).mockRestore();
  vi.mocked(rename).mockRestore();
  vi.mocked(cp).mockRestore();
});

const fsActual = (): Promise<typeof import("node:fs/promises")> =>
  vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

const denied = (syscall: string): Error =>
  Object.assign(new Error(`EACCES: permission denied, ${syscall}`), { code: "EACCES" });

const failSymlinks = (): void => {
  vi.mocked(symlink).mockRejectedValue(
    Object.assign(new Error("EPERM: operation not permitted, symlink"), { code: "EPERM" }),
  );
};

const TWO_SKILLS = ["skills/tracker", "skills/tracker-admin"];
const NO_SKILL_CHANGES = { add: [], replace: [], remove: [], kept: [], overwritten: [] };

test("setup copies every declared Skill to ~/.agents/skills and links each in ~/.claude/skills", async () => {
  const m = await machine({ skills: TWO_SKILLS });
  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  for (const name of ["tracker", "tracker-admin"]) {
    expect(await skillText(m.copyOf(name))).toBe("skill of 1.1.0");
    expect(await readlink(m.linkOf(name))).toBe(join("../../.agents/skills", name));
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
  const m = await setUpAt("1.0.0", [SKILL]);
  await rm(m.linkOf("tool"));
  await symlink(m.copyOf("tool"), m.linkOf("tool"), "dir");
  m.release("1.1.0", [SKILL]);

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { replace: [{ name: "tool" }] } });
  expect(await readlink(m.linkOf("tool"))).toBe(join("../../.agents/skills/tool"));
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

test("setup from a dev build at the registry's version reads the Skills it installs from the registry", async () => {
  const m = await machine({ installed: "1.1.0", latest: "1.1.0", skills: [SKILL] });
  const running = await m.npxCache({ version: "1.1.0", skills: [] });
  await theirFolder(m.copyOf("tool"), "someone else's tool");

  const r = await runOn(m, ["setup"], {}, running);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: m.copyOf("tool") });
  expect(m.calls.some(isInstall)).toBe(false);
});

test("setup records the installed version and every copy and link it wrote in skills.json", async () => {
  const m = await machine({ skills: TWO_SKILLS });
  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  const entry = (name: string) => ({
    copy: m.copyOf(name),
    hash: HASH,
    links: [{ path: m.linkOf(name), hash: null }],
  });
  expect(await readJson(m.recordPath)).toEqual({
    version: "1.1.0",
    skills: { tracker: entry("tracker"), "tracker-admin": entry("tracker-admin") },
  });
});

test("setup records a link-folder copy with its own hash", async () => {
  const m = await machine();
  failSymlinks();
  expect((await runOn(m, ["setup"], {}, await m.npxCache())).error).toBeUndefined();
  expect(await readJson(m.recordPath)).toMatchObject({
    skills: { tool: { links: [{ path: m.linkOf("tool"), hash: HASH }] } },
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
  expect(await readJson(m.recordPath)).toMatchObject({
    skills: { tool: { links: [{ path: link, hash: null }] } },
  });
});

test("setup links each Skill in every folder of globalSetup's links, ~/ meaning HOME", async () => {
  const m = await machine();
  const elsewhere = await scratch();
  const links = ["~/.harness/skills", elsewhere];
  const r = await runOn(m, ["setup"], { links }, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect(await readlink(join(m.home, ".harness/skills/tool"))).toBe(
    join("../../.agents/skills/tool"),
  );
  expect(await skillText(join(elsewhere, "tool"))).toBe("skill of 1.1.0");
  expect(existsSync(join(m.home, ".claude"))).toBe(false);
});

test("globalSetup refuses a links folder that is neither absolute nor under ~/", () => {
  expect(() => globalSetup({ links: ["skills", "~/ok"] })).toThrow(
    `globalSetup's links must be absolute or start with ~/, not "skills".`,
  );
});

test.each([
  ["the copy folder itself", "~/.agents/skills"],
  ["a folder inside the copy folder", "~/.agents/skills/more"],
])("setup refuses a links folder that is %s, and changes nothing", async (_, folder) => {
  const m = await setUpAt("1.0.0", [SKILL]);
  m.release("1.1.0", [SKILL]);
  const r = await runOn(m, ["setup"], { links: [folder] }, await m.npxCache());
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("INTERNAL");
  expect(r.error?.message).toContain(join(".agents/skills"));
  expect(m.calls.filter(isInstall)).toHaveLength(1);
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.0.0");
});

test("setup links relatively from where the links folder really is, when it is reached through a symlink", async () => {
  const m = await machine();
  const deep = join(m.root, "elsewhere/deeper/claude");
  await mkdir(deep, { recursive: true });
  await symlink(deep, join(m.home, ".claude"), "dir");
  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect(await skillText(m.linkOf("tool"))).toBe("skill of 1.1.0");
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
  expect(dry.data).toMatchObject({ skills: NO_SKILL_CHANGES });
  const r = await runOn(m, ["setup"], {}, running);
  expect(r.error).toBeUndefined();
  expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]);
  expect(await readdir(m.home)).toEqual([".config"]);
  expect(await readJson(m.recordPath)).toEqual({ version: "1.1.0", skills: {} });
});

test("setup from a package that does not ship its Skill keeps the Skill in place and fails as SKILL_MISSING", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  m.release("1.1.0", [SKILL], "nothing");

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("SKILL_MISSING");
  expect(r.error?.message).toContain(join(m.packageDir, SKILL, "SKILL.md"));
  expect(r.error?.hint).toContain("files");
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.0.0");
});

test("setup from a package missing its second Skill changes neither Skill", async () => {
  const m = await setUpAt("1.0.0", TWO_SKILLS);
  const before = await readFile(m.recordPath, "utf8");
  m.release("1.1.0", TWO_SKILLS);
  const installWithoutAdmin = async (args: readonly string[]) => {
    const outcome = await m.npm(args);
    if (isInstall(args)) await rm(join(m.packageDir, "skills/tracker-admin/SKILL.md"));
    return outcome;
  };
  const r = await cliOf(m).run(["setup"], {
    env: m.env,
    resources: [replace(npm, installWithoutAdmin)],
  });
  expect(r.error?.code).toBe("SKILL_MISSING");
  expect(await skillText(m.copyOf("tracker"))).toBe("skill of 1.0.0");
  expect(await skillText(m.copyOf("tracker-admin"))).toBe("skill of 1.0.0");
  expect(await readFile(m.recordPath, "utf8")).toBe(before);
});

test("setup from a package holding a file where a Skill folder belongs fails as SKILL_MISSING", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  m.release("1.1.0", [SKILL], "a file");
  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("SKILL_MISSING");
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.0.0");
});

test("setup with Skill issues fails as SKILL_INVALID, listing them, and installs nothing", async () => {
  const m = await machine();
  const running = await m.npxCache();
  await rm(join(running, "skills/tool/SKILL.md"));
  await mkdir(join(running, "skills/tool/SKILL.md"));

  const r = await runOn(m, ["setup"], {}, running);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("SKILL_INVALID");
  expect(r.error?.details).toEqual({
    issues: [`Skill "skills/tool" has a SKILL.md that is not a regular file.`],
  });
  expect(m.calls).toEqual([]);
});

test.each([
  ["setup", "."],
  ["setup", "../elsewhere"],
  ["update", "skills/.."],
])(
  "%s fails as SKILL_INVALID when the registry declares a Skill at %s, before installing",
  async (command, path) => {
    const m = await setUpAt("1.0.0", [SKILL]);
    m.release("1.1.0", [SKILL, path]);
    const r = await runOn(m, [command]);
    expect(r.exitCode).toBe(1);
    expect(r.error?.code).toBe("SKILL_INVALID");
    expect(r.error?.details).toEqual({ issues: [expect.stringContaining(`"${path}"`)] });
    expect(m.calls.filter(isInstall)).toHaveLength(1);
    expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.0.0");
  },
);

test("setup over an unrecorded ~/.agents/skills copy fails as SKILL_CONFLICT and installs nothing", async () => {
  const m = await machine({ skills: TWO_SKILLS });
  const copy = m.copyOf("tracker");
  await theirFolder(copy, "someone else's tracker");

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: copy });
  expect(r.error?.hint).toContain(`\`${copy}\` is in the way: move it aside`);
  expect(await skillText(copy)).toBe("someone else's tracker");
  expect(m.calls.some(isInstall)).toBe(false);
  expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tracker"]);
  expect(existsSync(join(m.home, ".claude"))).toBe(false);
});

test("setup over an unrecorded ~/.claude/skills entry, with no copy in the way, fails as SKILL_CONFLICT", async () => {
  const m = await machine({ skills: TWO_SKILLS });
  const link = m.linkOf("tracker");
  await theirFolder(link, "someone else's tracker");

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
  await theirFolder(theirs, "someone else's tracker");

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: theirs });
  expect(m.calls.some(isInstall)).toBe(true);
  expect(await skillText(theirs)).toBe("someone else's tracker");
  expect(existsSync(join(m.home, ".claude"))).toBe(false);
});

test("setup replaces a recorded copy changed since it was written, and lists it as overwritten", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  await writeFile(join(m.copyOf("tool"), "notes.md"), "my own notes");
  m.release("1.1.0", [SKILL]);

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { overwritten: [m.copyOf("tool")] } });
  expect(await isGone(join(m.copyOf("tool"), "notes.md"))).toBe(true);
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.1.0");
});

test("setup --dry-run lists a recorded copy changed since it was written as overwritten, and leaves it", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  await writeFile(join(m.copyOf("tool"), "notes.md"), "my own notes");

  const r = await runOn(m, ["setup", "--dry-run"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { overwritten: [m.copyOf("tool")] } });
  expect(await readFile(join(m.copyOf("tool"), "notes.md"), "utf8")).toBe("my own notes");
});

test("update replaces a recorded link-folder copy changed since it was written, and lists it as overwritten", async () => {
  failSymlinks();
  const m = await setUpAt("1.0.0", [SKILL]);
  await writeFile(join(m.linkOf("tool"), "notes.md"), "my own notes");
  m.release("2.0.0", [SKILL]);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { overwritten: [m.linkOf("tool")] } });
  expect(await isGone(join(m.linkOf("tool"), "notes.md"))).toBe(true);
  expect(await skillText(m.linkOf("tool"))).toBe("skill of 2.0.0");
});

test("a folder appearing at a Skill's path while setup stages its copy is left, and setup fails as SKILL_CONFLICT", async () => {
  const m = await machine();
  const actual = await fsActual();
  vi.mocked(cp).mockImplementation(async (from, to, options) => {
    await actual.cp(from, to, options);
    if (String(to).includes(join(".agents", "skills"))) {
      await theirFolder(m.copyOf("tool"), "made meanwhile");
    }
  });

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(await skillText(m.copyOf("tool"))).toBe("made meanwhile");
  expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tool"]);
});

test("a copy that cannot be swapped in leaves the earlier copy in place", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  m.release("1.1.0", [SKILL]);
  const actual = await fsActual();
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (String(to) === m.copyOf("tool") && basename(String(from)).startsWith(".tool-new-")) {
      throw denied("rename");
    }
    return actual.rename(from, to);
  });

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error?.code).toBe("WRITE_DENIED");
  expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.0.0");
  expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tool"]);
});

test("update recopies a Skill already at its target from the newly installed package", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  m.release("1.1.0", [SKILL]);
  const copy = m.copyOf("tool");
  const link = m.linkOf("tool");

  const dry = await runOn(m, ["update", "--dry-run"]);
  expect(dry.data).toMatchObject({
    skills: {
      ...NO_SKILL_CHANGES,
      replace: [{ name: "tool", from: join(m.packageDir, SKILL), copy, links: [link] }],
    },
  });
  expect(await skillText(copy)).toBe("skill of 1.0.0");

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(await skillText(copy)).toBe("skill of 1.1.0");
  expect(await skillText(link)).toBe("skill of 1.1.0");
});

test("update without skills.json installs the CLI and touches no Skill folder", async () => {
  const m = await machine();
  await theirFolder(m.copyOf("tool"), "someone else's tool");

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: NO_SKILL_CHANGES });
  expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]);
  expect(await skillText(m.copyOf("tool"))).toBe("someone else's tool");
  expect(await readdir(m.home)).toEqual([".agents"]);
});

const V1 = ["skills/tracker", "skills/tracker-old"];
const V2 = ["skills/tracker", "skills/tracker-admin"];

test("update installs Skills the new version adds, replaces kept ones and removes dropped ones", async () => {
  const m = await setUpAt("1.0.0", V1);
  m.release("2.0.0", V2);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({
    skills: {
      add: [{ name: "tracker-admin" }],
      replace: [{ name: "tracker" }],
      remove: [{ name: "tracker-old", paths: [m.linkOf("tracker-old"), m.copyOf("tracker-old")] }],
      kept: [],
      overwritten: [],
    },
  });
  expect(await isGone(m.copyOf("tracker-old"))).toBe(true);
  expect(await isGone(m.linkOf("tracker-old"))).toBe(true);
  expect(await skillText(m.linkOf("tracker-admin"))).toBe("skill of 2.0.0");
  expect(await skillText(m.linkOf("tracker"))).toBe("skill of 2.0.0");
  expect(await readJson(m.recordPath)).toMatchObject({ version: "2.0.0" });
});

test("re-running setup after a version dropped a Skill removes it", async () => {
  const m = await setUpAt("1.0.0", V1);
  m.release("1.1.0", ["skills/tracker"]);

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect(await isGone(m.copyOf("tracker-old"))).toBe(true);
  expect(await isGone(m.linkOf("tracker-old"))).toBe(true);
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
      remove: [{ name: "tracker-old", paths: [m.linkOf("tracker-old"), m.copyOf("tracker-old")] }],
      kept: [],
      overwritten: [],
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

test("update fails as SKILL_CONFLICT before installing when the registry's Skills meet an unrecorded folder", async () => {
  const m = await setUpAt("1.0.0", V1);
  m.release("2.0.0", V2);
  await theirFolder(m.copyOf("tracker-admin"), "someone else's admin");

  const r = await runOn(m, ["update"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: m.copyOf("tracker-admin") });
  expect(m.calls.filter(isInstall)).toHaveLength(1);
  expect(await skillText(m.copyOf("tracker-admin"))).toBe("someone else's admin");
});

test("update removes a link recorded under a CLAUDE_CONFIG_DIR that is no longer set", async () => {
  const claude = await scratch();
  const m = await setUpAt("1.0.0", V1, { CLAUDE_CONFIG_DIR: claude });
  m.release("2.0.0", V2);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(await isGone(join(claude, "skills/tracker"))).toBe(true);
  expect(await isGone(join(claude, "skills/tracker-old"))).toBe(true);
  expect(await readlink(m.linkOf("tracker"))).toBe(join("../../.agents/skills/tracker"));
});

test("update leaves a dropped Skill's copy that changed since install, lists it as kept, and removes its link", async () => {
  const m = await setUpAt("1.0.0", V1);
  await writeFile(join(m.copyOf("tracker-old"), "notes.md"), "my own notes");
  m.release("2.0.0", V2);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { kept: [m.copyOf("tracker-old")] } });
  expect(await readFile(join(m.copyOf("tracker-old"), "notes.md"), "utf8")).toBe("my own notes");
  expect(await isGone(m.linkOf("tracker-old"))).toBe(true);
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
  expect(await isGone(m.copyOf("tracker-old"))).toBe(true);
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

test("update keeps a dropped Skill's link whose text names the copy but resolves elsewhere", async () => {
  const m = await machine({ installed: "1.0.0", latest: "1.0.0", skills: V1 });
  const real = join(m.root, "other/claude");
  await mkdir(real, { recursive: true });
  await symlink(real, join(m.home, ".claude"), "dir");
  expect((await runOn(m, ["setup"])).error).toBeUndefined();
  const theirs = join(m.root, "other/.agents/skills/tracker-old");
  await theirFolder(theirs, "someone else's tracker-old");
  await rm(m.linkOf("tracker-old"));
  await symlink("../../.agents/skills/tracker-old", m.linkOf("tracker-old"), "dir");
  m.release("2.0.0", V2);

  const r = await runOn(m, ["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { kept: [m.linkOf("tracker-old")] } });
  expect(await skillText(m.linkOf("tracker-old"))).toBe("someone else's tracker-old");
});

test("update fails as SKILL_CONFLICT when the installed package declares a Skill over an unrecorded folder", async () => {
  let onInstall = (): void => undefined;
  const m = await setUpAt(
    "1.0.0",
    V1,
    {},
    {
      answer: (args) => {
        if (isInstall(args)) onInstall();
        return undefined;
      },
    },
  );
  m.release("2.0.0", V1);
  onInstall = () => m.release("2.0.0", V2);
  const theirs = m.copyOf("tracker-admin");
  await theirFolder(theirs, "someone else's admin");

  const r = await runOn(m, ["update"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: theirs });
  expect(m.calls.filter(isInstall)).toHaveLength(2);
  expect(await skillText(theirs)).toBe("someone else's admin");
  expect(existsSync(m.copyOf("tracker-old"))).toBe(true);
});

testWithFileModes(
  "a Skill folder update may not write fails as WRITE_DENIED naming the path",
  async () => {
    const m = await setUpAt("1.0.0", [SKILL]);
    m.release("1.1.0", [SKILL]);
    const skills = join(m.home, ".agents/skills");
    await chmod(skills, 0o555);
    try {
      const r = await runOn(m, ["update"]);
      expect(r.exitCode).toBe(5);
      expect(r.error?.code).toBe("WRITE_DENIED");
      expect(r.error?.hint).toContain(m.copyOf("tool"));
    } finally {
      await chmod(skills, 0o755);
    }
    expect(await skillText(m.copyOf("tool"))).toBe("skill of 1.0.0");
  },
);

testWithFileModes(
  "setup failing at a link records only what it wrote, so a folder made later at an unwritten path is never deleted",
  async () => {
    const m = await machine({ skills: TWO_SKILLS });
    const links = join(m.home, ".claude/skills");
    await mkdir(links, { recursive: true });
    await chmod(links, 0o555);
    try {
      const failed = await runOn(m, ["setup"], {}, await m.npxCache());
      expect(failed.error?.code).toBe("WRITE_DENIED");
    } finally {
      await chmod(links, 0o755);
    }
    expect(await readJson(m.recordPath)).toEqual({
      version: null,
      skills: { tracker: { copy: m.copyOf("tracker"), hash: HASH, links: [] } },
    });

    await theirFolder(m.copyOf("tracker-admin"), "made later");
    m.release("1.1.0", ["skills/tracker"]);
    const r = await runOn(m, ["setup"], {}, await m.npxCache());
    expect(r.error).toBeUndefined();
    expect(await skillText(m.copyOf("tracker-admin"))).toBe("made later");
  },
);

testWithFileModes(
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
    expect(await readlink(m.linkOf("tracker-admin"))).toBe(
      join("../../.agents/skills/tracker-admin"),
    );
  },
);

test("setup re-run after failing at a second Skill succeeds over the first Skill's link-folder copy", async () => {
  const m = await machine({ skills: TWO_SKILLS });
  failSymlinks();
  const actual = await fsActual();
  vi.mocked(rename).mockImplementation(async (from, to) => {
    if (String(to) === m.linkOf("tracker-admin")) throw denied("rename");
    return actual.rename(from, to);
  });
  const failed = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(failed.error?.code).toBe("WRITE_DENIED");
  expect((await lstat(m.linkOf("tracker"))).isDirectory()).toBe(true);
  vi.mocked(rename).mockImplementation(actual.rename);

  const r = await runOn(m, ["setup"], {}, await m.npxCache());
  expect(r.error).toBeUndefined();
  expect(await skillText(m.linkOf("tracker-admin"))).toBe("skill of 1.1.0");
});

test.each([
  ["still declared, fails as SKILL_CONFLICT", "tracker"],
  ["dropped, is kept", "tracker-old"],
])("a recorded link replaced by one pointing at itself, %s", async (_, name) => {
  const m = await setUpAt("1.0.0", V1);
  await rm(m.linkOf(name));
  await symlink(name, m.linkOf(name), "dir");
  m.release("2.0.0", V2);

  const r = await runOn(m, ["update"]);
  if (name === "tracker") {
    expect(r.error?.code).toBe("SKILL_CONFLICT");
    expect(r.error?.details).toEqual({ path: m.linkOf(name) });
  } else {
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ skills: { kept: [m.linkOf(name)] } });
  }
  expect(await readlink(m.linkOf(name))).toBe(name);
});

test("update --dry-run lists a recorded copy changed since it was written as overwritten, and leaves it", async () => {
  const m = await setUpAt("1.0.0", [SKILL]);
  await writeFile(join(m.copyOf("tool"), "notes.md"), "my own notes");
  m.release("2.0.0", [SKILL]);

  const r = await runOn(m, ["update", "--dry-run"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ skills: { overwritten: [m.copyOf("tool")] } });
  expect(await readFile(join(m.copyOf("tool"), "notes.md"), "utf8")).toBe("my own notes");
});
