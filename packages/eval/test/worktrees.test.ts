import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import {
  type Builder,
  buildRefs,
  findBuilder,
  removeWorktrees,
  resolveRefs,
  type Variant,
  type Worktree,
} from "../src/refs.ts";
import { eventually, TEST_TIMEOUT_MS } from "./eval-batch.ts";

const TODO_PACKAGE = "examples/todo";
const TODO_MANIFEST = JSON.stringify({ bin: { todo: "./todo.ts" } });

const SYSTEM_PATH = "/usr/bin:/bin";
const KERNEL = "node_modules/@duyquangnvx/agentcli";

const gitIn = (repo: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd: repo,
    encoding: "utf8",
  }).trim();

async function tempRepo(files: (repo: string) => Promise<void>): Promise<string> {
  const repo = await realpath(await mkdtemp(join(tmpdir(), "eval-repo-")));
  gitIn(repo, "init", "-q");
  await files(repo);
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-q", "-m", "c");
  return repo;
}

const withManifest = async (repo: string) => {
  await mkdir(join(repo, TODO_PACKAGE), { recursive: true });
  await writeFile(join(repo, TODO_PACKAGE, "package.json"), TODO_MANIFEST);
};

const withExample = async (repo: string) => {
  await withManifest(repo);
  await writeFile(join(repo, "examples/todo/todo.ts"), "");
};

/** A `pnpm` that records its argv in `<dir>/argv`, runs `script`, then links the example's kernel to `kernel`. */
async function fakePnpm(
  script = "",
  kernel = "packages/agentcli",
): Promise<{ bin: string; dir: string }> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "fake-pnpm-")));
  const bin = join(dir, "bin");
  await mkdir(bin);
  await writeFile(
    join(bin, "pnpm"),
    `#!/bin/sh
FAKE_DIR=${dir}
echo "$@" > ${dir}/argv
${script}
mkdir -p examples/todo/node_modules/@duyquangnvx "${kernel}"
ln -s "$(cd "${kernel}" && pwd)" examples/todo/${KERNEL}
`,
    { mode: 0o755 },
  );
  return { bin, dir };
}

const PS_NO_SUCH_PID = 1;

const alive = (pid: number): boolean => {
  try {
    const state = execFileSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
    return !state.trim().startsWith("Z");
  } catch (error) {
    if (error instanceof Error && "status" in error && error.status === PS_NO_SUCH_PID)
      return false;
    throw error;
  }
};

const worktreePaths = (repo: string): string[] =>
  gitIn(repo, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));

interface Setup {
  readonly builder: Builder;
  readonly variants: readonly Variant[];
  readonly tempBase: string;
}

async function setup(repo: string, pnpmBin: string, refs = ["HEAD"]): Promise<Setup> {
  const env = { PATH: `${pnpmBin}:${SYSTEM_PATH}`, HOME: process.env.HOME ?? "" };
  const resolved = await resolveRefs(env, repo, refs, TODO_PACKAGE);
  if (resolved.kind !== "ok") throw new Error(`refs not resolved: ${resolved.kind}`);
  const builder = await findBuilder(env, repo, resolved.variants);
  if (builder.kind === "missing") throw new Error(`missing ${builder.tool}`);
  const tempBase = await realpath(await mkdtemp(join(tmpdir(), "eval-base-")));
  return { builder, variants: resolved.variants, tempBase };
}

async function build(s: Setup, signal = new AbortController().signal) {
  const kept: Worktree[] = [];
  const built = await buildRefs(
    s.builder,
    s.variants,
    s.tempBase,
    signal,
    (w) => kept.push(w),
    () => {},
    TODO_PACKAGE,
  );
  return { built, kept };
}

test(
  "removing the batch's worktrees leaves the repo's other worktrees registered, even one whose folder is gone",
  async () => {
    const repo = await tempRepo(withExample);
    const outside = join(await realpath(await mkdtemp(join(tmpdir(), "outside-"))), "tree");
    gitIn(repo, "worktree", "add", "-q", "--detach", outside, "HEAD");
    await rm(outside, { recursive: true });
    const pnpm = await fakePnpm();
    const s = await setup(repo, pnpm.bin);
    const { built, kept } = await build(s);
    expect(built.kind).toBe("built");
    expect(worktreePaths(repo)).toHaveLength(3);
    expect(await removeWorktrees(s.builder, kept)).toEqual([]);
    expect(worktreePaths(repo)).toEqual([repo, outside]);
    for (const w of kept) expect(existsSync(w.folder)).toBe(false);
  },
  TEST_TIMEOUT_MS,
);

test(
  "a batch worktree whose folder is already gone is unregistered by its own entry alone",
  async () => {
    const repo = await tempRepo(withExample);
    const outside = join(await realpath(await mkdtemp(join(tmpdir(), "outside-"))), "tree");
    gitIn(repo, "worktree", "add", "-q", "--detach", outside, "HEAD");
    await rm(outside, { recursive: true });
    const pnpm = await fakePnpm();
    const s = await setup(repo, pnpm.bin);
    const { kept } = await build(s);
    for (const w of kept) await rm(w.folder, { recursive: true });
    expect(await removeWorktrees(s.builder, kept)).toEqual([]);
    expect(worktreePaths(repo)).toEqual([repo, outside]);
  },
  TEST_TIMEOUT_MS,
);

test(
  "adding a ref's worktree runs no git hook of the repo, and pnpm loads no pnpmfile and runs no scripts",
  async () => {
    const repo = await tempRepo(withExample);
    const marker = join(repo, "..", `${repo.split("/").at(-1)}-hook-ran`);
    const hook = `#!/bin/sh\ntouch ${marker}\n`;
    await writeFile(join(repo, ".git/hooks/post-checkout"), hook, { mode: 0o755 });
    await mkdir(join(repo, "custom-hooks"));
    await writeFile(join(repo, "custom-hooks/post-checkout"), hook, { mode: 0o755 });
    gitIn(repo, "config", "core.hooksPath", join(repo, "custom-hooks"));
    const pnpm = await fakePnpm();
    const s = await setup(repo, pnpm.bin);
    const { built, kept } = await build(s);
    expect(built.kind).toBe("built");
    expect(existsSync(marker)).toBe(false);
    const argv = (await readFile(join(pnpm.dir, "argv"), "utf8")).trim().split(" ");
    expect(argv).toEqual(
      expect.arrayContaining(["--frozen-lockfile", "--ignore-scripts", "--ignore-pnpmfile"]),
    );
    await removeWorktrees(s.builder, kept);
  },
  TEST_TIMEOUT_MS,
);

test(
  "a ref whose example entry is a symlink or a folder is refused as unsupported",
  async () => {
    const linked = await tempRepo(async (repo) => {
      await withManifest(repo);
      await writeFile(join(repo, "elsewhere.ts"), "");
      await symlink("../../elsewhere.ts", join(repo, "examples/todo/todo.ts"));
    });
    const folder = await tempRepo(async (repo) => {
      await withManifest(repo);
      await mkdir(join(repo, "examples/todo/todo.ts"), { recursive: true });
      await writeFile(join(repo, "examples/todo/todo.ts/index.ts"), "");
    });
    const env = { PATH: SYSTEM_PATH };
    for (const repo of [linked, folder]) {
      expect(await resolveRefs(env, repo, ["HEAD"], TODO_PACKAGE)).toMatchObject({
        kind: "unsupported",
        ref: "HEAD",
        reason: expect.stringContaining("examples/todo/todo.ts"),
      });
    }
  },
  TEST_TIMEOUT_MS,
);

test(
  "a ref whose declared Skill has no SKILL.md, or a SKILL.md that is a link, is refused as unsupported, naming the Skill",
  async () => {
    const skilled = JSON.stringify({
      bin: { todo: "./todo.ts" },
      agentcli: { skills: ["skills/todo"] },
    });
    const withSkillManifest = async (repo: string) => {
      await withExample(repo);
      await writeFile(join(repo, TODO_PACKAGE, "package.json"), skilled);
      await mkdir(join(repo, TODO_PACKAGE, "skills/todo"), { recursive: true });
    };
    const missing = await tempRepo(async (repo) => {
      await withSkillManifest(repo);
      await writeFile(join(repo, TODO_PACKAGE, "skills/todo/notes.md"), "");
    });
    const linked = await tempRepo(async (repo) => {
      await withSkillManifest(repo);
      await writeFile(join(repo, TODO_PACKAGE, "real.md"), "");
      await symlink("../../real.md", join(repo, TODO_PACKAGE, "skills/todo/SKILL.md"));
    });
    const env = { PATH: SYSTEM_PATH };
    for (const repo of [missing, linked]) {
      expect(await resolveRefs(env, repo, ["HEAD"], TODO_PACKAGE)).toMatchObject({
        kind: "unsupported",
        ref: "HEAD",
        reason: expect.stringContaining("skills/todo"),
      });
    }
  },
  TEST_TIMEOUT_MS,
);

test(
  "a built ref whose kernel resolves outside its worktree fails the build before any run",
  async () => {
    const repo = await tempRepo(withExample);
    const elsewhere = await realpath(await mkdtemp(join(tmpdir(), "kernel-")));
    const pnpm = await fakePnpm("", elsewhere);
    const s = await setup(repo, pnpm.bin);
    const { built, kept } = await build(s);
    expect(built).toMatchObject({ kind: "failed", ref: "HEAD" });
    await removeWorktrees(s.builder, kept);
    expect(worktreePaths(repo)).toEqual([repo]);
  },
  TEST_TIMEOUT_MS,
);

test(
  "a build cancelled during the install kills the install's whole process group, a child ignoring SIGTERM included, before it returns",
  async () => {
    const repo = await tempRepo(withExample);
    const pnpm = await fakePnpm(
      `sh -c 'trap "" TERM; echo $$ > "$0"; exec sleep 30' "$FAKE_DIR/child" & sleep 1000`,
    );
    const s = await setup(repo, pnpm.bin);
    const abort = new AbortController();
    const child = join(pnpm.dir, "child");
    void eventually(() => existsSync(child), "the install's child starts").then(() =>
      abort.abort(),
    );
    const { built, kept } = await build(s, abort.signal);
    expect(built.kind).toBe("cancelled");
    const pid = Number((await readFile(child, "utf8")).trim());
    expect(alive(pid)).toBe(false);
    expect(await removeWorktrees(s.builder, kept)).toEqual([]);
    expect(worktreePaths(repo)).toEqual([repo]);
  },
  TEST_TIMEOUT_MS,
);
