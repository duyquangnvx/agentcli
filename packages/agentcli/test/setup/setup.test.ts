import { chmodSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";
import { z } from "zod";

import { createCli, replace } from "../../src/index.ts";
import { globalSetup, type NpmOutcome, npm } from "../../src/setup/index.ts";
import { cliOf, isInstall, machine, npmFailure, REGISTRY_FLAG, runOn } from "./machine.ts";

const MODES_DENY_ACCESS = process.platform !== "win32" && process.getuid?.() !== 0;
// oxlint-disable-next-line vitest/no-disabled-tests, vitest/valid-title -- file modes are POSIX-only: Node's chmod cannot deny access on Windows (https://nodejs.org/api/fs.html#file-modes), and they do not bind root; valid-title reads runIf's condition as a title.
const testWithFileModes = test.runIf(MODES_DENY_ACCESS);

test("setup installs the latest version globally, with the registry flag on every npm call", async () => {
  const m = await machine();
  const r = await runOn(m, ["setup"]);
  expect(r.error).toBeUndefined();
  expect(r.exitCode).toBe(0);
  expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]);
  expect(m.calls.every((args) => args.includes(REGISTRY_FLAG))).toBe(true);
});

test("setup reinstalls a version already installed, to repair it", async () => {
  const m = await machine({ installed: "1.1.0", latest: "1.1.0" });
  const r = await runOn(m, ["setup"]);
  expect(r.exitCode).toBe(0);
  expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]);
});

test("setup --dry-run lists the install, the copy and every link, and touches nothing", async () => {
  const m = await machine();
  const r = await runOn(m, ["setup", "--dry-run"]);
  expect(r.exitCode).toBe(0);
  expect(r.data).toEqual({
    package: "@acme/tool",
    from: "1.0.0",
    latest: "1.1.0",
    prefix: m.prefix,
    registry: "https://npm.acme.dev/",
    skills: {
      add: [
        {
          name: "tool",
          from: join(m.packageDir, "skills/tool"),
          copy: join(m.home, ".agents/skills/tool"),
          links: [join(m.home, ".claude/skills/tool")],
        },
      ],
      replace: [],
      remove: [],
      kept: [],
      overwritten: [],
    },
  });
  expect(r.dryRun).toEqual({ command: "tool setup" });
  expect(m.calls.some(isInstall)).toBe(false);
  expect(await readdir(m.home)).toEqual([]);
});

test("a registry option makes npm install from that registry instead of publishConfig.registry", async () => {
  const m = await machine({ manifest: { registry: "https://git.acme.dev/npm/" } });
  const r = await runOn(m, ["setup"], { registry: "https://npm.acme.dev/" });
  expect(r.exitCode).toBe(0);
  expect(m.calls).toContainEqual(["install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]);
});

test("setup --help describes setup without a Setup Line, and lists the variables it reads", async () => {
  const m = await machine();
  const r = await runOn(m, ["setup", "--help"]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toContain("Install the latest version of this CLI globally");
  expect(r.stdout).not.toContain("npx");
  for (const name of ["HOME", "XDG_CONFIG_HOME", "CLAUDE_CONFIG_DIR"]) {
    expect(r.stdout).toContain(name);
  }
});

test.each([
  ["nothing", ""],
  ["two paths", "/usr/local\n/usr/local\n"],
  ["a relative path", "usr/local\n"],
  ["the variable unexpanded", "%npm_config_global_prefix%\n"],
])(
  "npm printing %s as the global prefix fails as NPM_FAILED with what it printed",
  async (_, stdout) => {
    const m = await machine({
      answer: (args) => (args[0] === "exec" ? { code: 0, stdout, stderr: "" } : undefined),
    });
    const r = await runOn(m, ["setup", "--dry-run"]);
    expect(r.exitCode).toBe(1);
    expect(r.error?.code).toBe("NPM_FAILED");
    expect(r.error?.details).toMatchObject({ stdout: stdout.trim() });
  },
);

test("npm exiting non-zero fails as NPM_FAILED with its arguments and the end of its stderr", async () => {
  const noise = Array.from({ length: 30 }, (_, i) => `npm http fetch ${i}`);
  const stderr = [...noise, "npm error code ETARGET", "npm error notarget No matching version"];
  const m = await machine({
    answer: (args) => (isInstall(args) ? npmFailure(`${stderr.join("\n")}\n`) : undefined),
  });
  const r = await runOn(m, ["setup"]);
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("NPM_FAILED");
  expect(r.error?.details).toMatchObject({
    argv: ["npm", "install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG],
  });
  const { stderr: tail } = z.object({ stderr: z.array(z.string()) }).parse(r.error?.details);
  expect(tail.at(-1)).toBe("npm error notarget No matching version");
  expect(tail).toContain("npm http fetch 29");
  expect(tail).not.toContain("npm http fetch 0");
});

const NPM_VIEW_E404 = [
  "npm error code E404",
  "npm error 404 Not Found - GET https://npm.acme.dev/@acme%2ftool - Not found",
  "npm error 404",
  "npm error 404  The requested resource '@acme/tool@latest' could not be found or you do not have permission to access it.",
].join("\n");

const failingView = (args: readonly string[]) =>
  args[0] === "view" ? npmFailure(NPM_VIEW_E404) : undefined;

test("a registry without the package fails as PACKAGE_NOT_FOUND, naming the package and the registry", async () => {
  const m = await machine({ answer: failingView });
  const r = await runOn(m, ["setup", "--dry-run"]);
  expect(r.exitCode).toBe(1);
  expect(r.error).toMatchObject({
    code: "PACKAGE_NOT_FOUND",
    details: { package: "@acme/tool", registry: "https://npm.acme.dev/" },
  });
  expect(r.error?.hint).toMatch(/publish/);
});

test("a package missing from npm's own registry gives a null registry", async () => {
  const m = await machine({ answer: failingView, manifest: { name: "tool", registry: undefined } });
  const r = await runOn(m, ["setup", "--dry-run"]);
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
  const m = await machine({ answer: (args) => (isInstall(args) ? npmFailure(stderr) : undefined) });
  const r = await runOn(m, ["setup"]);
  expect(r.error?.code).toBe("NPM_FAILED");
  expect(r.error?.details).toMatchObject({
    argv: ["npm", "install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG],
    stderr: stderr.split("\n"),
  });
});

test("npm denied a write to the prefix fails as WRITE_DENIED, exit 5, naming the path", async () => {
  const stderr = [
    "npm error code EACCES",
    "npm error syscall mkdir",
    "npm error path /usr/local/lib/node_modules/@acme",
    "npm error errno -13",
  ].join("\n");
  const m = await machine({ answer: (args) => (isInstall(args) ? npmFailure(stderr) : undefined) });
  const r = await runOn(m, ["setup"]);
  expect(r.exitCode).toBe(5);
  expect(r.error?.code).toBe("WRITE_DENIED");
  expect(r.error?.hint).toContain("/usr/local/lib/node_modules/@acme");
});

test("without packageDir in createCli, setup fails as INTERNAL naming the missing option", async () => {
  const m = await machine();
  const cli = createCli({ name: "tool", version: "1.0.0", commands: { ...globalSetup() } });
  const r = await cli.run(["setup", "--dry-run"], { env: m.env, resources: [replace(npm, m.npm)] });
  expect(r.exitCode).toBe(1);
  expect(r.error?.code).toBe("INTERNAL");
  expect(r.error?.message).toContain("packageDir");
  expect(m.calls).toEqual([]);
});

test("a signal during an npm step fails as NPM_FAILED, naming the signal, with a hint to re-run setup", async () => {
  const cancel = new AbortController();
  const m = await machine();
  const blocked = (): Promise<NpmOutcome> =>
    new Promise((resolve) => {
      cancel.signal.addEventListener("abort", () =>
        resolve({ code: null, stdout: "", stderr: "" }),
      );
    });
  const npmUntilCancelled = (args: readonly string[]) => {
    if (isInstall(args)) {
      setImmediate(() => cancel.abort("SIGTERM"));
      return blocked();
    }
    return m.npm(args);
  };
  const r = await cliOf(m).run(["setup"], {
    env: m.env,
    signal: cancel.signal,
    resources: [replace(npm, npmUntilCancelled)],
  });
  expect(r.exitCode).toBe(1);
  expect(r.error).toMatchObject({
    code: "NPM_FAILED",
    details: {
      argv: ["npm", "install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG],
      signal: "SIGTERM",
    },
  });
  expect(r.error?.hint).toContain("tool setup");
  expect(r.error?.hint).toMatch(/partial/);
});

test("setup installs the package its plan read, even when package.json changes before apply", async () => {
  let packageDir = "";
  const m = await machine({
    answer: (args) => {
      if (args[0] === "exec") {
        writeFileSync(
          join(packageDir, "package.json"),
          JSON.stringify({ name: "@other/thing", version: "9.0.0" }),
        );
      }
      return undefined;
    },
  });
  packageDir = m.packageDir;
  const r = await runOn(m, ["setup"]);
  expect(r.exitCode).toBe(0);
  expect(r.data).toMatchObject({ package: "@acme/tool", from: "1.0.0", latest: "1.1.0" });
  expect(m.calls.filter(isInstall)).toEqual([["install", "-g", "@acme/tool@1.1.0", REGISTRY_FLAG]]);
});

test.each([
  ["JSON", '["1.1.0"]\n'],
  ["nothing", ""],
  ["two lines", "1.1.0\n1.2.0\n"],
  ["a prerelease with empty identifiers", "1.2.3-..\n"],
  ["a number with a leading zero", "01.2.3\n"],
])(
  "npm view printing %s as the latest version fails as NPM_FAILED with what it printed",
  async (_, stdout) => {
    const m = await machine({
      answer: (args) => (args[0] === "view" ? { code: 0, stdout, stderr: "" } : undefined),
    });
    const r = await runOn(m, ["setup", "--dry-run"]);
    expect(r.exitCode).toBe(1);
    expect(r.error?.code).toBe("NPM_FAILED");
    expect(r.error?.details).toMatchObject({ stdout: stdout.trim() });
  },
);

testWithFileModes(
  "a package.json setup may not read fails as WRITE_DENIED, exit 5, naming the path",
  async () => {
    const m = await machine();
    const cli = cliOf(m);
    const manifest = join(m.packageDir, "package.json");
    chmodSync(manifest, 0);
    const r = await cli.run(["setup", "--dry-run"], {
      env: m.env,
      resources: [replace(npm, m.npm)],
    });
    expect(r.exitCode).toBe(5);
    expect(r.error?.code).toBe("WRITE_DENIED");
    expect(r.error?.hint).toContain(manifest);
  },
);

test("a global prefix ending in a space keeps it", async () => {
  const prefix = "/opt/npm prefix ";
  const m = await machine({
    answer: (args) =>
      args[0] === "exec" ? { code: 0, stdout: `${prefix}\n`, stderr: "" } : undefined,
  });
  const r = await runOn(m, ["setup", "--dry-run"]);
  expect(r.error).toBeUndefined();
  expect(r.data).toMatchObject({ prefix });
});
