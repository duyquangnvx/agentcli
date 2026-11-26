import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { expect, test } from "vitest";

import { fakePnpm, pathWith, realGit, withClone, WORKTREE_PREFIX, worktreeOf } from "./clone.ts";
import { batch, eventually, TEST_TIMEOUT_MS, whenHanging } from "./eval-batch.ts";

const SLOW_REMOVE_S = 5;

async function slowRemoveGit(): Promise<string> {
  const bin = await mkdtemp(join(tmpdir(), "slow-git-"));
  await writeFile(
    join(bin, "git"),
    `#!/bin/sh
case " $* " in *" worktree remove "*) sleep ${SLOW_REMOVE_S} ;; esac
exec ${realGit} "$@"
`,
    { mode: 0o755 },
  );
  return bin;
}

test(
  "a batch cancelled while a ref installs fails BATCH_CANCELLED, starts no run, and removes the worktrees",
  async () => {
    await withClone(async (clone) => {
      const pnpm = await fakePnpm(1, "exec sleep 1000");
      const abort = new AbortController();
      let watched: Promise<void> = Promise.resolve();
      const { fake, result } = await batch(
        ["pass"],
        [
          "--task",
          "2",
          "--mode",
          "without-skill",
          "--repeats",
          "1",
          "--ref",
          "HEAD",
          "--runs",
          "1",
        ],
        {
          env: clone.env,
          path: (f) => pathWith(f.bin, pnpm.bin),
          signal: () => {
            watched = eventually(
              () => existsSync(join(pnpm.dir, "install-1")),
              "the install starts",
            ).then(() => abort.abort("SIGINT"));
            return abort.signal;
          },
        },
      );
      await watched;
      expect(result.error?.code).toBe("BATCH_CANCELLED");
      expect(await fake.started()).toEqual([]);
      await eventually(
        async () => (await clone.leftovers()).length === 0,
        "the cancelled batch's worktree is removed",
      );
    });
  },
  TEST_TIMEOUT_MS,
);

test(
  "a batch cancelled during its runs fails BATCH_CANCELLED even when removing its worktree is slow, and removes it after",
  async () => {
    await withClone(async (clone) => {
      const abort = new AbortController();
      let watched: Promise<void> = Promise.resolve();
      const { env } = clone;
      const slowGit = await slowRemoveGit();
      const cancelled = await batch(
        ["hang"],
        [
          "--task",
          "2",
          "--mode",
          "without-skill",
          "--repeats",
          "1",
          "--ref",
          "HEAD",
          "--runs",
          "1",
        ],
        {
          env,
          path: (f) => pathWith(slowGit, f.bin),
          signal: (fake) => {
            watched = whenHanging(fake, 1).then(() => abort.abort("SIGINT"));
            return abort.signal;
          },
        },
      );
      await watched;
      expect(cancelled.result.error?.code).toBe("BATCH_CANCELLED");
      const tmp = env.TMPDIR ?? "";
      const [folder] = (await readdir(tmp)).filter((name) => name.startsWith(WORKTREE_PREFIX));
      expect(folder).toBeDefined();
      expect(await readFile(join(tmp, folder ?? "", "owner"), "utf8")).toBe(`${process.pid}\n`);
      const broken = await batch(
        ["breakStore"],
        [
          "--task",
          "2",
          "--mode",
          "without-skill",
          "--repeats",
          "1",
          "--ref",
          "HEAD",
          "--runs",
          "1",
        ],
        { env, path: (f) => pathWith(f.bin) },
      );
      expect(broken.result.data).toMatchObject({ runs: 1, errors: 1 });
      const [run] = await broken.fake.started();
      expect(existsSync(dirname(worktreeOf(run?.shim ?? "")))).toBe(false);
      await eventually(
        async () => (await clone.leftovers()).length === 0,
        "the cancelled batch's worktree is removed",
      );
    });
  },
  TEST_TIMEOUT_MS,
);

async function gitLostAfterAdd(): Promise<string> {
  const bin = await mkdtemp(join(tmpdir(), "lost-git-"));
  await writeFile(
    join(bin, "git"),
    `#!/bin/sh
${realGit} "$@"
status=$?
case " $* " in *" worktree add "*) chmod -x "$0" ;; esac
exit $status
`,
    { mode: 0o755 },
  );
  return bin;
}

test(
  "a batch cancelled during its runs whose worktree cleanup fails still fails BATCH_CANCELLED, and logs the cleanup failure",
  async () => {
    await withClone(async (clone) => {
      const abort = new AbortController();
      let watched: Promise<void> = Promise.resolve();
      const lostGit = await gitLostAfterAdd();
      const { result } = await batch(
        ["hang"],
        [
          "--task",
          "2",
          "--mode",
          "without-skill",
          "--repeats",
          "1",
          "--ref",
          "HEAD",
          "--runs",
          "1",
        ],
        {
          env: clone.env,
          path: (f) => pathWith(lostGit, f.bin),
          signal: (fake) => {
            watched = whenHanging(fake, 1).then(() => abort.abort("SIGINT"));
            return abort.signal;
          },
        },
      );
      await watched;
      expect(result.error?.code).toBe("BATCH_CANCELLED");
      expect(result.stderr).toContain("could not remove the worktrees");
    });
  },
  TEST_TIMEOUT_MS,
);

const deadPid = (): number => {
  const { pid } = spawnSync("/usr/bin/true");
  if (pid === undefined) throw new Error("/usr/bin/true did not start");
  return pid;
};

test(
  "a --ref run first removes the worktrees a dead batch left in TMPDIR, folder and git's entry, and keeps a live batch's, an unowned one or one whose owner is not a pid in digits or past every pid",
  async () => {
    await withClone(async (clone) => {
      const tmp = clone.env.TMPDIR ?? "";
      const worktree = async (name: string, owner: string | null) => {
        const folder = join(tmp, `${WORKTREE_PREFIX}${name}`);
        execFileSync(
          "git",
          ["worktree", "add", "--quiet", "--detach", join(folder, "tree"), "HEAD"],
          { cwd: clone.repo },
        );
        if (owner !== null) await writeFile(join(folder, "owner"), owner);
        return folder;
      };
      const dead = await worktree("dead", `${deadPid()}\n`);
      const live = await worktree("live", `${process.pid}\n`);
      const unowned = await worktree("unowned", null);
      const notDigits = await worktree("hex", `0x${deadPid().toString(16)}\n`);
      const pastPids = await worktree("past", "2147483648\n");
      const { result } = await batch(
        ["pass"],
        [
          "--task",
          "2",
          "--mode",
          "without-skill",
          "--repeats",
          "1",
          "--ref",
          "HEAD",
          "--runs",
          "1",
        ],
        { env: clone.env, path: (f) => pathWith(f.bin) },
      );
      expect(result.data).toMatchObject({ runs: 1, passed: 1 });
      expect(existsSync(dead)).toBe(false);
      expect(existsSync(join(live, "tree"))).toBe(true);
      expect(existsSync(join(unowned, "tree"))).toBe(true);
      expect(existsSync(join(notDigits, "tree"))).toBe(true);
      expect(existsSync(join(pastPids, "tree"))).toBe(true);
      const left = await clone.leftovers();
      expect(left.filter((path) => path.includes(`${WORKTREE_PREFIX}dead`))).toEqual([]);
      expect(left).toHaveLength(8);
    });
  },
  TEST_TIMEOUT_MS,
);

async function failingPruneGit(): Promise<string> {
  const bin = await mkdtemp(join(tmpdir(), "prune-git-"));
  await writeFile(
    join(bin, "git"),
    `#!/bin/sh
case " $* " in *" worktree prune "*) echo "prune broke" >&2; exit 3 ;; esac
exec ${realGit} "$@"
`,
    { mode: 0o755 },
  );
  return bin;
}

test(
  "a --ref run whose git worktree prune fails logs its exit code and output, and goes on",
  async () => {
    await withClone(async (clone) => {
      const pruneGit = await failingPruneGit();
      const { result } = await batch(
        ["pass"],
        [
          "--task",
          "2",
          "--mode",
          "without-skill",
          "--repeats",
          "1",
          "--ref",
          "HEAD",
          "--runs",
          "1",
        ],
        { env: clone.env, path: (f) => pathWith(pruneGit, f.bin) },
      );
      expect(result.data).toMatchObject({ runs: 1, passed: 1 });
      expect(result.stderr).toContain("git worktree prune exited 3");
      expect(result.stderr).toContain("prune broke");
    });
  },
  TEST_TIMEOUT_MS,
);

test(
  "a batch whose worktree cleanup fails, uncancelled, fails rather than reporting success",
  async () => {
    await withClone(async (clone) => {
      const lostGit = await gitLostAfterAdd();
      const { result } = await batch(
        ["pass"],
        [
          "--task",
          "2",
          "--mode",
          "without-skill",
          "--repeats",
          "1",
          "--ref",
          "HEAD",
          "--runs",
          "1",
        ],
        { env: clone.env, path: (f) => pathWith(lostGit, f.bin) },
      );
      expect(result.exitCode).not.toBe(0);
      expect(result.error).toBeDefined();
    });
  },
  TEST_TIMEOUT_MS,
);

const CANCEL_ANSWER_MS = 1_500;

async function slowPruneGit(): Promise<{ bin: string; pruning: string }> {
  const bin = await mkdtemp(join(tmpdir(), "slow-prune-git-"));
  const pruning = join(bin, "pruning");
  await writeFile(
    join(bin, "git"),
    `#!/bin/sh
case " $* " in *" worktree prune "*) touch '${pruning}'; sleep ${SLOW_REMOVE_S} ;; esac
exec ${realGit} "$@"
`,
    { mode: 0o755 },
  );
  return { bin, pruning };
}

test(
  "a batch cancelled while git worktree prune runs fails BATCH_CANCELLED within 1.5 s",
  async () => {
    await withClone(async (clone) => {
      const git = await slowPruneGit();
      const abort = new AbortController();
      let abortedAt = Number.POSITIVE_INFINITY;
      let watched: Promise<void> = Promise.resolve();
      const { result } = await batch(
        ["pass"],
        [
          "--task",
          "2",
          "--mode",
          "without-skill",
          "--repeats",
          "1",
          "--ref",
          "HEAD",
          "--runs",
          "1",
        ],
        {
          env: clone.env,
          path: (f) => pathWith(git.bin, f.bin),
          signal: () => {
            watched = eventually(() => existsSync(git.pruning), "the prune starts").then(() => {
              abortedAt = performance.now();
              abort.abort("SIGINT");
            });
            return abort.signal;
          },
        },
      );
      const answeredMs = performance.now() - abortedAt;
      await watched;
      expect(result.error?.code).toBe("BATCH_CANCELLED");
      expect(answeredMs).toBeLessThanOrEqual(CANCEL_ANSWER_MS);
    });
  },
  TEST_TIMEOUT_MS,
);
