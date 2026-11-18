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
import { createCli } from "../src/index.ts";
import { globalSetup, type NpmResult, type NpmRunner, setupLineOf } from "../src/setup/index.ts";
import { npmBesideNode } from "../src/setup/npm.ts";
import {
  installTo,
  type Machine,
  machine,
  NO_SYNC,
  npxCache,
  REGISTRY_FLAG,
  readRecord,
  recordEarlier,
  SKILL,
  scratch,
  setupCli,
  updateCli,
  writePackage,
} from "./setup-machine.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, symlink: vi.fn(fs.symlink) };
});

test("the Setup Line carries the scope's registry flag for a scoped name with a registry", async () => {
  const packageDir = await scratch();
  await writePackage(packageDir, {
    name: "@acme/tool",
    version: "1.0.0",
    registry: "https://npm.acme.dev/",
  });
  expect(setupLineOf(packageDir)).toBe(
    "npx -y --@acme:registry=https://npm.acme.dev/ @acme/tool@latest setup",
  );
});

test("a registry option installs from that registry instead of the one the package publishes to", async () => {
  const packageDir = await scratch();
  await writePackage(packageDir, {
    name: "@acme/tool",
    version: "1.0.0",
    registry: "https://git.acme.dev/api/v4/projects/7/packages/npm/",
  });
  expect(setupLineOf(packageDir, { registry: "https://npm.acme.dev/" })).toBe(
    "npx -y --@acme:registry=https://npm.acme.dev/ @acme/tool@latest setup",
  );
});

test("the Setup Line has a plain registry flag for an unscoped name, and none without a registry", async () => {
  const withRegistry = await scratch();
  await writePackage(withRegistry, {
    name: "tool",
    version: "1.0.0",
    registry: "https://npm.acme.dev/",
  });
  expect(setupLineOf(withRegistry)).toBe(
    "npx -y --registry=https://npm.acme.dev/ tool@latest setup",
  );

  const without = await scratch();
  await writePackage(without, { name: "@acme/tool", version: "1.0.0" });
  expect(setupLineOf(without)).toBe("npx -y @acme/tool@latest setup");
});

test("update --dry-run shows what it would install and changes nothing", async () => {
  const m = await machine();
  const r = await updateCli(m).run(["update", "--dry-run"]);
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual({
    package: "@acme/tool",
    from: "1.0.0",
    latest: "1.1.0",
    prefix: m.prefix,
    upToDate: false,
    skills: NO_SYNC,
  });
  expect(m.calls.some((args) => args[0] === "install")).toBe(false);
});

test("update installs the latest version globally from the package's registry", async () => {
  const m = await machine();
  const r = await updateCli(m).run(["update"]);
  expect(r.exitCode).toBe(0);
  expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]);
  expect(m.calls.every((args) => args.includes(REGISTRY_FLAG))).toBe(true);
});

test("update refuses a package that is not the npm global install, with the Setup Line as hint", async () => {
  const m = await machine();
  const elsewhere = join(await scratch(), "clone");
  await installTo(elsewhere, "1.0.0");
  const r = await updateCli(m, elsewhere).run(["update"]);
  expect(r.exitCode).toBe(2);
  expect(r.error).toMatchObject({
    code: "NOT_GLOBAL_INSTALL",
    hint: `npx -y ${REGISTRY_FLAG} @acme/tool@latest setup`,
  });
  expect(m.calls.some((args) => args[0] === "install")).toBe(false);
});

test("update refuses a global install that is a symlink, as from npm link", async () => {
  const m = await machine();
  const clone = join(await scratch(), "clone");
  await installTo(clone, "1.0.0");
  await rm(m.globalDir, { recursive: true });
  await symlink(clone, m.globalDir);
  const r = await updateCli(m, m.globalDir).run(["update", "--dry-run"]);
  expect(r.error?.code).toBe("NOT_GLOBAL_INSTALL");
});

const REAL_NPM_TIMEOUT_MS = 30_000;

test(
  "update from a dev build checks the real npm and changes nothing",
  async () => {
    const packageDir = await scratch();
    await writePackage(packageDir, { name: "agentcli-no-such-tool", version: "1.0.0" });
    const commands = { ...globalSetup({ home: await scratch() }) };
    const cli = createCli({ name: "tool", packageDir, commands });
    const r = await cli.run(["update", "--dry-run"]);
    expect(r.error?.code).toBe("NOT_GLOBAL_INSTALL");
  },
  REAL_NPM_TIMEOUT_MS,
);

test.each([
  ["on", "1.2.0", "1.2.0"],
  ["ahead of", "1.10.0", "1.9.0"],
  ["a release ahead of the prerelease", "2.0.0", "2.0.0-beta.3"],
])("update %s latest changes nothing and says so", async (_, installed, latest) => {
  const m = await machine({ installed, latest });
  const r = await updateCli(m).run(["update"]);
  expect(r.exitCode).toBe(0);
  expect(r.data).toMatchObject({ from: installed, latest, upToDate: true, skills: NO_SYNC });
  expect(m.calls.some((args) => args[0] === "install")).toBe(false);
});

test("update installs a release over its own prerelease", async () => {
  const m = await machine({ installed: "2.0.0-beta.3", latest: "2.0.0" });
  const r = await updateCli(m).run(["update"]);
  expect(r.data).toMatchObject({ upToDate: false });
  expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@2.0.0", REGISTRY_FLAG]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(symlink).mockReset();
});

const failSymlinks = (): void => {
  vi.mocked(symlink).mockRejectedValue(
    Object.assign(new Error("EPERM: operation not permitted, symlink"), { code: "EPERM" }),
  );
};

const withRealNpmPrefix = (m: Machine): Machine => ({
  ...m,
  npm: (args) => (args[0] === "view" || args[0] === "install" ? m.npm(args) : npmBesideNode(args)),
});

test(
  "setup and update find a global prefix whose path holds a UUID, which npm redacts in what it prints",
  async () => {
    const m = withRealNpmPrefix(
      await machine({ prefixName: "prefix-123e4567-e89b-12d3-a456-426614174000" }),
    );
    vi.stubEnv("npm_config_prefix", m.prefix);

    const updated = await updateCli(m).run(["update", "--dry-run"]);
    expect(updated.error).toBeUndefined();
    expect(updated.data).toMatchObject({ prefix: m.prefix, upToDate: false });

    const set = await setupCli(m, await npxCache()).run(["setup"]);
    expect(set.error).toBeUndefined();
    const copy = join(m.home, ".agents/skills/tool");
    expect(await readFile(join(copy, "SKILL.md"), "utf8")).toBe("skill of 1.1.0");
  },
  REAL_NPM_TIMEOUT_MS,
);

const userNpmrc = async (lines: string[]): Promise<void> => {
  const file = join(await scratch(), "npmrc");
  await writeFile(file, `${lines.join("\n")}\n`);
  vi.stubEnv("npm_config_userconfig", file);
};

const runIn = async <T>(dir: string, step: () => Promise<T>): Promise<T> => {
  const before = process.cwd();
  process.chdir(dir);
  try {
    return await step();
  } finally {
    process.chdir(before);
  }
};

test(
  "update finds the global prefix from inside a project whose .npmrc sets another prefix",
  async () => {
    const m = withRealNpmPrefix(await machine());
    await userNpmrc([`prefix=${m.prefix}`]);
    const project = await scratch();
    await writeFile(join(project, "package.json"), JSON.stringify({ name: "project" }));
    await writeFile(join(project, ".npmrc"), `prefix=${join(project, "elsewhere")}\n`);

    const r = await runIn(project, () => updateCli(m).run(["update", "--dry-run"]));
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ prefix: m.prefix });
  },
  REAL_NPM_TIMEOUT_MS,
);

test(
  "update finds the global prefix from inside a project with workspaces turned on",
  async () => {
    const m = withRealNpmPrefix(await machine());
    vi.stubEnv("npm_config_prefix", m.prefix);
    const project = await scratch();
    await writeFile(
      join(project, "package.json"),
      JSON.stringify({ name: "project", workspaces: ["a", "b"] }),
    );
    for (const name of ["a", "b"]) {
      await mkdir(join(project, name));
      await writeFile(join(project, name, "package.json"), JSON.stringify({ name }));
    }
    await writeFile(join(project, ".npmrc"), "workspaces=true\n");

    const r = await runIn(project, () => updateCli(m).run(["update", "--dry-run"]));
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ prefix: m.prefix });
  },
  REAL_NPM_TIMEOUT_MS,
);

test.skipIf(process.platform === "win32")(
  "update finds the global prefix when npm's script-shell is one whose echo prints nothing",
  async () => {
    const m = withRealNpmPrefix(await machine());
    vi.stubEnv("npm_config_prefix", m.prefix);
    const silentShell = join(await scratch(), "silent-shell");
    await writeFile(silentShell, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    await userNpmrc([`script-shell=${silentShell}`]);

    const r = await updateCli(m).run(["update", "--dry-run"]);
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ prefix: m.prefix });
  },
  REAL_NPM_TIMEOUT_MS,
);

test.each([
  ["nothing", ""],
  ["two paths", "/usr/local\n/usr/local\n"],
  ["a relative path", "usr/local\n"],
  ["the variable unexpanded", "%npm_config_global_prefix%\n"],
])(
  "npm printing %s for the global prefix fails as NPM_FAILED with what it printed",
  async (_, stdout) => {
    const m = await machine();
    const npm: NpmRunner = (args) =>
      args[0] === "exec" ? Promise.resolve({ exitCode: 0, stdout, stderr: "" }) : m.npm(args);
    const r = await updateCli({ ...m, npm }).run(["update", "--dry-run"]);
    expect(r.exitCode).toBe(1);
    expect(r.error?.code).toBe("NPM_FAILED");
    expect(r.error?.details).toMatchObject({ stdout: stdout.trim() });
  },
);

const npmFailure = (stderr: string): NpmResult => ({ exitCode: 1, stdout: "", stderr });

test("npm exiting non-zero fails as NPM_FAILED with its arguments and the end of its stderr", async () => {
  const noise = Array.from({ length: 30 }, (_, i) => `npm http fetch ${i}`);
  const stderr = [...noise, "npm error code ETARGET", "npm error notarget No matching version"];
  const m = await machine({ install: () => npmFailure(`${stderr.join("\n")}\n`) });
  const r = await updateCli(m).run(["update"]);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("NPM_FAILED");
  const details = r.error?.details as { argv: string[]; stderr: string[] };
  expect(details.argv).toEqual(["npm", "install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]);
  expect(details.stderr.at(-1)).toBe("npm error notarget No matching version");
  expect(details.stderr).not.toContain("npm http fetch 0");
});

const NPM_VIEW_E404 = [
  "npm error code E404",
  "npm error 404 Not Found - GET https://npm.acme.dev/@acme%2ftool - Not found",
  "npm error 404",
  "npm error 404  The requested resource '@acme/tool@latest' could not be found or you do not have permission to access it.",
].join("\n");

test("a registry without the package fails as PACKAGE_NOT_FOUND naming the package and the registry", async () => {
  const m = await machine({ view: () => npmFailure(NPM_VIEW_E404) });
  const r = await setupCli(m, await npxCache()).run(["setup", "--dry-run"]);
  expect(r.exitCode).toBe(1);
  expect(r.error).toMatchObject({
    code: "PACKAGE_NOT_FOUND",
    details: { package: "@acme/tool", registry: "https://npm.acme.dev/" },
  });
  expect(r.error?.hint).toMatch(/publish/);
});

test("a package missing from npm's own registry names that registry as npm's configured one", async () => {
  const m = await machine({ view: () => npmFailure(NPM_VIEW_E404) });
  const packageDir = await scratch();
  await writePackage(packageDir, { name: "tool", version: "1.0.0" });
  const r = await setupCli(m, packageDir).run(["setup", "--dry-run"]);
  expect(r.error).toMatchObject({
    code: "PACKAGE_NOT_FOUND",
    details: { package: "tool", registry: null },
  });
});

test("a dependency the registry lacks fails the install as NPM_FAILED with npm's stderr", async () => {
  const stderr = [
    "npm error code E404",
    "npm error 404 Not Found - GET https://registry.npmjs.org/left-pad-gone - Not found",
    "npm error 404  The requested resource 'left-pad-gone@^1.0.0' could not be found or you do not have permission to access it.",
  ].join("\n");
  const m = await machine({ install: () => npmFailure(stderr) });
  const r = await updateCli(m).run(["update"]);
  expect(r.error?.code).toBe("NPM_FAILED");
  expect(r.error?.details).toMatchObject({
    argv: ["npm", "install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG],
    stderr: stderr.split("\n"),
  });
});

test("npm denied a write to the prefix fails as WRITE_DENIED naming the path", async () => {
  const stderr = [
    "npm error code EACCES",
    "npm error syscall mkdir",
    "npm error path /usr/local/lib/node_modules/@acme",
    "npm error errno -13",
  ].join("\n");
  const m = await machine({ install: () => npmFailure(stderr) });
  const r = await updateCli(m).run(["update"]);
  expect(r.exitCode).toBe(5);
  expect(r.error?.code).toBe("WRITE_DENIED");
  expect(r.error?.hint).toContain("/usr/local/lib/node_modules/@acme");
});

test("update recopies a skill already at its target from the newly installed package", async () => {
  const m = await machine();
  const copy = join(m.home, ".agents/skills/tool");
  const link = join(m.home, ".claude/skills/tool");
  await mkdir(copy, { recursive: true });
  await writeFile(join(copy, "SKILL.md"), "skill of 0.9.0");
  await writeFile(join(copy, "stale.md"), "from 0.9.0");
  await mkdir(join(m.home, ".claude/skills"), { recursive: true });
  await symlink("../../.agents/skills/tool", link);
  await recordEarlier(m);

  const dry = await updateCli(m).run(["update", "--dry-run"]);
  expect(dry.data.skills).toEqual({
    ...NO_SYNC,
    replace: [{ name: "tool", from: join(m.globalDir, SKILL), copy, links: [link] }],
  });
  expect(await readFile(join(copy, "SKILL.md"), "utf8")).toBe("skill of 0.9.0");

  const r = await updateCli(m).run(["update"]);
  expect(r.exitCode).toBe(0);
  expect(await readFile(join(copy, "SKILL.md"), "utf8")).toBe("skill of 1.1.0");
  expect(await readFile(join(link, "SKILL.md"), "utf8")).toBe("skill of 1.1.0");
  expect(existsSync(join(copy, "stale.md"))).toBe(false);
});

test("update without skills.json installs the CLI and touches no skill folder", async () => {
  const m = await machine();
  const copy = join(m.home, ".agents/skills/tool");
  await mkdir(copy, { recursive: true });
  await writeFile(join(copy, "SKILL.md"), "someone else's tool");

  const r = await updateCli(m).run(["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data.skills).toEqual({ ...NO_SYNC, kept: [] });
  expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]);
  expect(await readFile(join(copy, "SKILL.md"), "utf8")).toBe("someone else's tool");
  expect(await readdir(m.home)).toEqual([".agents"]);
});

test.skipIf(process.platform === "win32")(
  "a skill folder update may not write fails as WRITE_DENIED naming the path",
  async () => {
    const m = await machine();
    const skills = join(m.home, ".agents/skills");
    await mkdir(join(skills, "tool"), { recursive: true });
    await recordEarlier(m);
    await chmod(skills, 0o555);
    try {
      const r = await updateCli(m).run(["update"]);
      expect(r.exitCode).toBe(5);
      expect(r.error?.code).toBe("WRITE_DENIED");
      expect(r.error?.hint).toContain(join(skills, "tool"));
    } finally {
      await chmod(skills, 0o755);
    }
  },
);

test("setup --dry-run lists the install, the copy and every link, and touches nothing", async () => {
  const m = await machine({ installed: "1.0.0", latest: "1.1.0" });
  const r = await setupCli(m, await npxCache()).run(["setup", "--dry-run"]);
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual({
    package: "@acme/tool",
    from: "1.1.0",
    latest: "1.1.0",
    prefix: m.prefix,
    skills: {
      ...NO_SYNC,
      add: [
        {
          name: "tool",
          from: join(m.globalDir, SKILL),
          copy: join(m.home, ".agents/skills/tool"),
          links: [join(m.home, ".claude/skills/tool")],
        },
      ],
    },
  });
  expect(m.calls.some((args) => args[0] === "install")).toBe(false);
  expect(await readdir(m.home)).toEqual([]);
});

test("setup installs the latest version and copies the skill from the installed package", async () => {
  const m = await machine({ installed: "1.0.0", latest: "1.1.0" });
  const r = await setupCli(m, await npxCache()).run(["setup"]);
  expect(r.exitCode).toBe(0);
  expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]);
  const copy = join(m.home, ".agents/skills/tool");
  expect(await readFile(join(copy, "SKILL.md"), "utf8")).toBe("skill of 1.1.0");
});

const TWO_SKILLS = ["skills/tracker", "skills/tracker-admin"];

test("setup copies every declared Skill to ~/.agents/skills and links each in ~/.claude/skills", async () => {
  const m = await machine({ skills: TWO_SKILLS });
  const r = await setupCli(m, await npxCache("1.1.0", TWO_SKILLS)).run(["setup"]);
  expect(r.error).toBeUndefined();
  for (const name of ["tracker", "tracker-admin"]) {
    const copy = join(m.home, ".agents/skills", name);
    const link = join(m.home, ".claude/skills", name);
    expect(await readFile(join(copy, "SKILL.md"), "utf8")).toBe("skill of 1.1.0");
    expect(await readlink(link)).toBe(`../../.agents/skills/${name}`);
  }
});

test("setup reinstalls a version already installed, to repair it", async () => {
  const m = await machine({ installed: "1.1.0", latest: "1.1.0" });
  const r = await setupCli(m, m.globalDir).run(["setup"]);
  expect(r.exitCode).toBe(0);
  expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]);
});

test("setup replaces an earlier copy and an earlier link, linking .claude relatively to the copy", async () => {
  const m = await machine();
  const copy = join(m.home, ".agents/skills/tool");
  const link = join(m.home, ".claude/skills/tool");
  await mkdir(copy, { recursive: true });
  await writeFile(join(copy, "stale.md"), "from 0.9.0");
  await mkdir(join(m.home, ".claude/skills"), { recursive: true });
  await symlink(copy, link, "dir");
  await recordEarlier(m);

  const r = await setupCli(m, await npxCache()).run(["setup"]);
  expect(r.exitCode).toBe(0);
  expect(existsSync(join(copy, "stale.md"))).toBe(false);
  expect(await readlink(link)).toBe("../../.agents/skills/tool");
  expect(await readFile(join(link, "SKILL.md"), "utf8")).toBe("skill of 1.1.0");
});

test("setup copies the skill into a link folder where a symlink cannot be made", async () => {
  const m = await machine();
  const link = join(m.home, ".claude/skills/tool");
  failSymlinks();
  const r = await setupCli(m, await npxCache()).run(["setup"]);
  expect(r.exitCode).toBe(0);
  expect((await lstat(link)).isDirectory()).toBe(true);
  expect(await readFile(join(link, "SKILL.md"), "utf8")).toBe("skill of 1.1.0");
});

test("where a symlink cannot be made, each Skill's docs is a copy, and update replaces it with the new version's", async () => {
  const m = await machine({ installed: "1.0.0", latest: "1.0.0" });
  failSymlinks();
  const set = await setupCli(m, m.globalDir).run(["setup"]);
  expect(set.error).toBeUndefined();
  const docs = join(m.home, ".agents/skills/tool/docs");
  expect((await lstat(docs)).isDirectory()).toBe(true);
  expect(await readFile(join(docs, "deploy.md"), "utf8")).toBe("# Deploy\n\ndeploy of 1.0.0");
  m.release("2.0.0", [SKILL]);

  const r = await updateCli(m).run(["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data.skills.kept).toEqual([]);
  expect(await readFile(join(docs, "deploy.md"), "utf8")).toBe("# Deploy\n\ndeploy of 2.0.0");
  expect(await readFile(join(m.home, ".claude/skills/tool/docs/deploy.md"), "utf8")).toBe(
    "# Deploy\n\ndeploy of 2.0.0",
  );
});

test("update removes a dropped Skill's link folder copy, whose docs link a copy cannot keep relative", async () => {
  const m = await machine({ installed: "1.0.0", latest: "1.0.0", skills: TWO_SKILLS });
  const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  vi.mocked(symlink).mockImplementation(async (target, path, type) => {
    if (String(path).includes(".claude")) {
      throw Object.assign(new Error("EPERM: operation not permitted, symlink"), { code: "EPERM" });
    }
    return fs.symlink(target, path, type);
  });
  const set = await setupCli(m, m.globalDir).run(["setup"]);
  expect(set.error).toBeUndefined();
  m.release("2.0.0", ["skills/tracker"]);

  const r = await updateCli(m).run(["update"]);
  expect(r.error).toBeUndefined();
  expect(r.data.skills.kept).toEqual([]);
  expect(existsSync(join(m.home, ".claude/skills/tracker-admin"))).toBe(false);
});

test("setup records the installed version and every copy and link it wrote in skills.json", async () => {
  const m = await machine({ skills: TWO_SKILLS });
  const r = await setupCli(m, await npxCache("1.1.0", TWO_SKILLS)).run(["setup"]);
  expect(r.error).toBeUndefined();
  const hash = expect.stringMatching(/^[0-9a-f]{64}$/);
  expect(await readRecord(join(m.home, ".config/tool/skills.json"))).toEqual({
    version: "1.1.0",
    packageDir: m.globalDir,
    skills: {
      tracker: {
        copy: join(m.home, ".agents/skills/tracker"),
        links: [join(m.home, ".claude/skills/tracker")],
        hash,
      },
      "tracker-admin": {
        copy: join(m.home, ".agents/skills/tracker-admin"),
        links: [join(m.home, ".claude/skills/tracker-admin")],
        hash,
      },
    },
  });
});

test("setup writes skills.json under XDG_CONFIG_HOME when it is set", async () => {
  const m = await machine();
  const config = await scratch();
  const r = await setupCli(m, await npxCache()).run(["setup"], {
    env: { XDG_CONFIG_HOME: config },
  });
  expect(r.error).toBeUndefined();
  expect(await readRecord(join(config, "tool/skills.json"))).toMatchObject({ version: "1.1.0" });
  expect(existsSync(join(m.home, ".config"))).toBe(false);
});

test("setup links each Skill under CLAUDE_CONFIG_DIR when it is set, and records that link", async () => {
  const m = await machine();
  const claude = await scratch();
  const r = await setupCli(m, await npxCache()).run(["setup"], {
    env: { CLAUDE_CONFIG_DIR: claude },
  });
  expect(r.error).toBeUndefined();
  const link = join(claude, "skills/tool");
  expect(await readFile(join(link, "SKILL.md"), "utf8")).toBe("skill of 1.1.0");
  expect(existsSync(join(m.home, ".claude"))).toBe(false);
  expect(await readRecord(join(m.home, ".config/tool/skills.json"))).toMatchObject({
    skills: { tool: { links: [link] } },
  });
});

test("setup of a CLI without Skills installs it and records no Skills", async () => {
  const m = await machine({ skills: [] });
  const cli = setupCli(m, await npxCache("1.1.0", []));
  expect((await cli.run(["setup", "--dry-run"])).data).toMatchObject({ skills: NO_SYNC });
  const r = await cli.run(["setup"]);
  expect(r.exitCode).toBe(0);
  expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]);
  expect(await readdir(m.home)).toEqual([".config"]);
  expect(await readRecord(join(m.home, ".config/tool/skills.json"))).toEqual({
    version: "1.1.0",
    packageDir: m.globalDir,
    skills: {},
  });
});

test("setup --help describes setup without a Setup Line", async () => {
  const m = await machine();
  const r = await setupCli(m, m.globalDir).run(["setup", "--help"]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toContain("Skill");
  expect(r.stdout).not.toContain("npx");
});

test("setup --help and update --help list CLAUDE_CONFIG_DIR", async () => {
  const m = await machine();
  const cli = setupCli(m, m.globalDir);
  expect((await cli.run(["setup", "--help"])).stdout).toContain("CLAUDE_CONFIG_DIR");
  expect((await cli.run(["update", "--help"])).stdout).toContain("CLAUDE_CONFIG_DIR");
});

test("setup from a package that does not ship its skill keeps the skill in place and fails as SKILL_MISSING", async () => {
  const m = await machine({ shipsSkill: false });
  const copy = join(m.home, ".agents/skills/tool");
  await mkdir(copy, { recursive: true });
  await writeFile(join(copy, "SKILL.md"), "skill of 0.9.0");
  await recordEarlier(m);

  const r = await setupCli(m, await npxCache()).run(["setup"]);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("SKILL_MISSING");
  expect(r.error?.message).toContain(join(m.globalDir, SKILL, "SKILL.md"));
  expect(r.error?.hint).toContain("files");
  expect(await readFile(join(copy, "SKILL.md"), "utf8")).toBe("skill of 0.9.0");
});

const withMode = async <T>(dir: string, mode: number, run: () => Promise<T>): Promise<T> => {
  await chmod(dir, mode);
  try {
    return await run();
  } finally {
    await chmod(dir, 0o755);
  }
};

test.skipIf(process.platform === "win32")(
  "setup under an unreadable ~/.agents fails as WRITE_DENIED naming the path, even on --dry-run",
  async () => {
    const m = await machine();
    const agents = join(m.home, ".agents");
    await mkdir(join(agents, "skills/tool"), { recursive: true });
    const cli = setupCli(m, await npxCache());
    const r = await withMode(agents, 0o000, () => cli.run(["setup", "--dry-run"]));
    expect(r.exitCode).toBe(5);
    expect(r.error?.code).toBe("WRITE_DENIED");
    expect(r.error?.hint).toContain(join(agents, "skills/tool"));
  },
);

test.skipIf(process.platform === "win32")(
  "update that cannot read the npm global folder fails as WRITE_DENIED naming the path",
  async () => {
    const m = await machine();
    const cli = updateCli(m);
    const scope = join(m.globalDir, "..");
    const r = await withMode(scope, 0o000, () => cli.run(["update", "--dry-run"]));
    expect(r.exitCode).toBe(5);
    expect(r.error?.code).toBe("WRITE_DENIED");
    expect(r.error?.hint).toContain(m.globalDir);
  },
);

test.each(["setup", "update"])(
  "%s in a CLI created without packageDir fails as INTERNAL, naming the option",
  async (command) => {
    const cli = createCli({ name: "tool", version: "1.0.0", commands: { ...globalSetup() } });
    const r = await cli.run([command, "--dry-run"]);
    expect(r.exitCode).toBe(1);
    expect(r.error?.code).toBe("INTERNAL");
    expect(r.error?.message).toContain("packageDir");
  },
);

test("setup over an unrecorded ~/.agents/skills copy fails as SKILL_CONFLICT and installs nothing", async () => {
  const m = await machine({ skills: TWO_SKILLS });
  const copy = join(m.home, ".agents/skills/tracker");
  await mkdir(copy, { recursive: true });
  await writeFile(join(copy, "SKILL.md"), "someone else's tracker");

  const r = await setupCli(m, await npxCache("1.1.0", TWO_SKILLS)).run(["setup"]);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: copy });
  expect(r.error?.hint).toBe(
    `remove \`${copy}\` if it is an older copy of this Skill, then re-run \`tool setup\``,
  );
  expect(await readFile(join(copy, "SKILL.md"), "utf8")).toBe("someone else's tracker");
  expect(m.calls.some((args) => args[0] === "install")).toBe(false);
  expect(await readdir(join(m.home, ".agents/skills"))).toEqual(["tracker"]);
  expect(existsSync(join(m.home, ".claude"))).toBe(false);
});

test("setup over an unrecorded ~/.claude/skills entry, with no copy in the way, fails as SKILL_CONFLICT", async () => {
  const m = await machine({ skills: TWO_SKILLS });
  const link = join(m.home, ".claude/skills/tracker");
  await mkdir(link, { recursive: true });
  await writeFile(join(link, "SKILL.md"), "someone else's tracker");

  const r = await setupCli(m, await npxCache("1.1.0", TWO_SKILLS)).run(["setup"]);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: link });
  expect(r.error?.hint).toContain(`remove \`${link}\``);
  expect(await readFile(join(link, "SKILL.md"), "utf8")).toBe("someone else's tracker");
  expect(m.calls.some((args) => args[0] === "install")).toBe(false);
  expect(existsSync(join(m.home, ".agents"))).toBe(false);
});

test.each([
  ["setup", "not json"],
  ["update", JSON.stringify({ version: "1.0.0", skills: [] })],
])(
  "%s over a malformed skills.json fails as RECORD_INVALID naming the file",
  async (command, text) => {
    const m = await machine();
    const path = join(m.home, ".config/tool/skills.json");
    await mkdir(join(m.home, ".config/tool"), { recursive: true });
    await writeFile(path, text);

    const r = await updateCli(m).run([command]);
    expect(r.exitCode).toBe(1);
    expect(r.error?.code).toBe("RECORD_INVALID");
    expect(r.error?.details).toEqual({ path });
    expect(r.error?.hint).toBe(
      `remove \`${path}\` and the Skill folders it lists, then re-run \`tool setup\``,
    );
    expect(r.stderr).not.toContain("    at ");
  },
);

test.skipIf(process.platform === "win32")(
  "setup re-run after a link folder denied its write succeeds over the copies the failed run wrote",
  async () => {
    const m = await machine({ skills: TWO_SKILLS });
    const links = join(m.home, ".claude/skills");
    await mkdir(links, { recursive: true });
    await chmod(links, 0o555);
    try {
      const failed = await setupCli(m, await npxCache("1.1.0", TWO_SKILLS)).run(["setup"]);
      expect(failed.error?.code).toBe("WRITE_DENIED");
      expect(existsSync(join(m.home, ".agents/skills/tracker"))).toBe(true);
    } finally {
      await chmod(links, 0o755);
    }

    const r = await setupCli(m, await npxCache("1.1.0", TWO_SKILLS)).run(["setup"]);
    expect(r.error).toBeUndefined();
    expect(await readlink(join(links, "tracker-admin"))).toBe("../../.agents/skills/tracker-admin");
  },
);

test("setup --dry-run from an older version lists the latest's Skills, read from the registry", async () => {
  const m = await machine({ latest: "1.1.0", skills: TWO_SKILLS });
  const r = await setupCli(m, await npxCache("1.0.0")).run(["setup", "--dry-run"]);
  expect(r.error).toBeUndefined();
  expect(r.data.skills.add.map(({ name }: { name: string }) => name)).toEqual([
    "tracker",
    "tracker-admin",
  ]);
  expect(m.calls).toContainEqual([
    "view",
    "@acme/tool@1.1.0",
    "agentcli.skills",
    "--json",
    REGISTRY_FLAG,
  ]);
});

test("setup fails as SKILL_CONFLICT when the installed package declares a Skill over an unrecorded folder", async () => {
  let release = (_version: string, _skills: readonly string[]): void => {};
  const m = await machine({
    install: () => {
      release("1.1.0", TWO_SKILLS);
      return undefined;
    },
  });
  release = m.release;
  const copy = join(m.home, ".agents/skills/tracker");
  await mkdir(copy, { recursive: true });
  await writeFile(join(copy, "SKILL.md"), "someone else's tracker");

  const r = await setupCli(m, await npxCache()).run(["setup"]);
  expect(r.error?.code).toBe("SKILL_CONFLICT");
  expect(r.error?.details).toEqual({ path: copy });
  expect(await readFile(join(copy, "SKILL.md"), "utf8")).toBe("someone else's tracker");
  expect(existsSync(join(m.home, ".claude"))).toBe(false);
});
