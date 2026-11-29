import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { tempDir } from "../../../scripts/temp-dir.ts";

const git = (...args: string[]): string =>
  execFileSync("git", args, { encoding: "utf8", cwd: import.meta.dirname }).trim();

const IDENTITY = ["-c", "user.name=eval-test", "-c", "user.email=eval-test@example.invalid"];
const CHECKOUT = git("rev-parse", "--show-toplevel");
export const WORKTREE_PREFIX = "agentcli-eval-ref-";

export interface Clone {
  readonly repo: string;
  readonly commit: (edit: (tree: string) => Promise<void>) => Promise<string>;
  readonly env: Readonly<Record<string, string>>;
  readonly leftovers: () => Promise<string[]>;
}

/** Runs `use` on a scratch clone of this repo, removed afterwards, so test commits never reach the real `.git`. */
export async function withClone(use: (clone: Clone) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "eval-clone-"));
  const repo = join(root, "repo");
  const tmp = join(root, "tmp");
  await mkdir(tmp);
  const inClone = (...args: string[]) =>
    execFileSync("git", [...IDENTITY, ...args], { encoding: "utf8", cwd: repo }).trim();
  execFileSync("git", ["clone", "--quiet", "--no-local", CHECKOUT, repo]);
  const head = inClone("rev-parse", "HEAD");
  const clone: Clone = {
    repo,
    async commit(edit) {
      inClone("checkout", "--quiet", "--detach", head);
      await edit(repo);
      inClone("add", "--all");
      inClone("commit", "--quiet", "--no-verify", "--allow-empty", "-m", "eval test ref");
      return inClone("rev-parse", "HEAD");
    },
    env: { HOME: process.env.HOME ?? "", EVAL_REPO: repo, TMPDIR: tmp },
    leftovers: async () => [
      ...inClone("worktree", "list", "--porcelain")
        .split("\n")
        .filter((line) => line.startsWith("worktree ") && line.includes(WORKTREE_PREFIX)),
      ...(await readdir(tmp))
        .filter((name) => name.startsWith(WORKTREE_PREFIX))
        .map((name) => join(tmp, name)),
    ],
  };
  try {
    await use(clone);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export const worktreeOf = (shim: string): string => {
  const example = /'([^']*\/examples\/todo\/todo\.ts)'/.exec(shim)?.[1] ?? "";
  return example.slice(0, -"/examples/todo/todo.ts".length);
};

const realPnpm = execFileSync("/usr/bin/which", ["pnpm"], { encoding: "utf8" }).trim();

/** A `pnpm` first on PATH that runs `script` for the nth install, after writing `<dir>/install-<n>`; the others go to the real one. */
export async function fakePnpm(nth: number, script: string): Promise<{ bin: string; dir: string }> {
  const dir = await tempDir("fake-pnpm-");
  const bin = join(dir, "bin");
  await mkdir(bin);
  await writeFile(
    join(bin, "pnpm"),
    `#!/bin/sh
n=$(ls ${dir} | grep -c install-)
n=$((n + 1))
touch ${dir}/install-$n
if [ "$n" = "${nth}" ]; then ${script}; fi
exec ${realPnpm} "$@"
`,
    { mode: 0o755 },
  );
  return { bin, dir };
}

export const pathWith = (...bins: string[]) => [...bins, process.env.PATH ?? ""].join(":");

export const realGit = execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim();
