import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

import { cli } from "../src/cli.ts";
import {
  batch,
  eventually,
  FIXTURE,
  PROMPT,
  TEST_TIMEOUT_MS,
  TOKEN,
  whenHanging,
} from "./eval-batch.ts";
import { fakeClaude } from "./fake-claude.ts";

// The last commit before the example moved to examples/todo, and one after it whose example has no `remove`.
const PRE_REWRITE = "34bc5a1";
const WITHOUT_REMOVE = "8b84b37";

const git = (...args: string[]): string =>
  execFileSync("git", args, { encoding: "utf8", cwd: import.meta.dirname }).trim();

const CHECKOUT = git("rev-parse", "--show-toplevel");
const WORKTREE_PREFIX = "agentcli-eval-ref-";
const IDENTITY = ["-c", "user.name=eval-test", "-c", "user.email=eval-test@example.invalid"];

interface Clone {
  readonly repo: string;
  /** Commits `edit`'s change to the clone's HEAD on a detached branch of its own and returns the commit. */
  readonly commit: (edit: (tree: string) => Promise<void>) => Promise<string>;
  readonly env: Readonly<Record<string, string>>;
  readonly leftovers: () => Promise<string[]>;
}

/** Runs `use` on a scratch clone of this repo, removed afterwards, so test commits never reach the real `.git`. */
async function withClone(use: (clone: Clone) => Promise<void>): Promise<void> {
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

/** Makes the tree's todo example a CLI that declares no Skill, as one from before its Skill. */
async function withoutSkill(tree: string): Promise<void> {
  await rm(join(tree, "examples/todo/skills"), { recursive: true, force: true });
  const manifest = join(tree, "examples/todo/package.json");
  const { agentcli: _, ...rest } = JSON.parse(await readFile(manifest, "utf8"));
  await writeFile(manifest, JSON.stringify(rest));
}

/** A folder holding only a link to `git`, so a PATH of it has git and no pnpm or claude. */
async function gitOnly(): Promise<string> {
  const bin = await mkdtemp(join(tmpdir(), "git-only-"));
  await symlink(
    execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim(),
    join(bin, "git"),
  );
  return bin;
}

const toolsEnv = async (path: string) => ({
  CLAUDE_CODE_OAUTH_TOKEN: TOKEN,
  EVAL_RESULTS_DIR: await mkdtemp(join(tmpdir(), "eval-results-")),
  PATH: path,
  HOME: process.env.HOME ?? "",
});

test(
  "--ref given twice plans each task on both refs, resolved to their commits, and the command repeats them",
  async () => {
    const env = await toolsEnv(process.env.PATH ?? "");
    const r = await cli.run(
      [
        "run",
        "--task",
        "2",
        "--mode",
        "without-skill",
        "--repeats",
        "3",
        "--ref",
        "HEAD",
        "--ref",
        WITHOUT_REMOVE,
        "--dry-run",
      ],
      { env },
    );
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({
      refs: [
        { name: "HEAD", commit: git("rev-parse", "HEAD") },
        { name: WITHOUT_REMOVE, commit: git("rev-parse", WITHOUT_REMOVE) },
      ],
      runs: 6,
      command: `pnpm eval run --task 2 --ref HEAD --ref ${WITHOUT_REMOVE} --mode without-skill --model claude-opus-5-5 --parallel 3 --repeats 3 --runs 6`,
    });
  },
  TEST_TIMEOUT_MS,
);

test(
  "a ref from before the kernel rewrite is refused before any run, naming the ref, dry run included",
  async () => {
    await withClone(async (clone) => {
      const fake = await fakeClaude({ behaviours: ["pass"] });
      const env = {
        ...(await toolsEnv(`${fake.bin}:${process.env.PATH ?? ""}`)),
        ...clone.env,
      };
      for (const extra of [["--dry-run"], ["--runs", "2"]]) {
        const r = await cli.run(
          ["run", "--task", "2", "--repeats", "1", "--ref", "HEAD", "--ref", PRE_REWRITE, ...extra],
          { env },
        );
        expect(r.exitCode).toBe(2);
        expect(r.error?.code).toBe("REF_UNSUPPORTED");
        expect(r.error?.message).toContain(PRE_REWRITE);
        expect(r.error?.message).toContain("examples/todo/package.json");
      }
      expect(await fake.started()).toEqual([]);
      expect(await clone.leftovers()).toEqual([]);
    });
  },
  TEST_TIMEOUT_MS,
);

test(
  "a ref naming no commit fails UNKNOWN_REF, and a ref given twice DUPLICATE_REF, before any run",
  async () => {
    const fake = await fakeClaude({ behaviours: ["pass"] });
    const env = await toolsEnv(`${fake.bin}:${process.env.PATH ?? ""}`);
    const unknown = await cli.run(
      ["run", "--task", "2", "--repeats", "1", "--ref", "no-such-ref-x", "--runs", "1"],
      { env },
    );
    expect(unknown.exitCode).toBe(2);
    expect(unknown.error?.code).toBe("UNKNOWN_REF");
    expect(unknown.error?.message).toContain("no-such-ref-x");
    const twice = await cli.run(
      ["run", "--task", "2", "--repeats", "1", "--ref", "HEAD", "--ref", "HEAD", "--runs", "2"],
      { env },
    );
    expect(twice.error?.code).toBe("DUPLICATE_REF");
    expect(await fake.started()).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

test(
  "--ref without git or pnpm on PATH fails TOOL_NOT_FOUND naming the tool, before any run",
  async () => {
    const fake = await fakeClaude({ behaviours: ["pass"] });
    const noGit = await cli.run(["run", "--task", "2", "--ref", "HEAD", "--dry-run"], {
      env: await toolsEnv(fake.bin),
    });
    expect(noGit.error?.code).toBe("TOOL_NOT_FOUND");
    expect(noGit.error?.message).toContain("`git`");
    const noPnpm = await cli.run(
      ["run", "--task", "2", "--repeats", "1", "--ref", "HEAD", "--runs", "2"],
      { env: await toolsEnv(`${fake.bin}:/usr/bin:/bin`) },
    );
    expect(noPnpm.error?.code).toBe("TOOL_NOT_FOUND");
    expect(noPnpm.error?.message).toContain("`pnpm`");
    expect(await fake.started()).toEqual([]);
  },
  TEST_TIMEOUT_MS,
);

const worktreeOf = (shim: string): string => {
  const example = /'([^']*\/examples\/todo\/todo\.ts)'/.exec(shim)?.[1] ?? "";
  return example.slice(0, -"/examples/todo/todo.ts".length);
};

test(
  "each ref runs the same tasks on its own worktree's todo, side by side in the report, and the worktrees are removed after",
  async () => {
    await withClone(async (clone) => {
      const { fake, result, report } = await batch(
        ["probeRemove"],
        [
          "--task",
          "2",
          "--mode",
          "without-skill",
          "--repeats",
          "2",
          "--ref",
          WITHOUT_REMOVE,
          "--ref",
          "HEAD",
          "--runs",
          "4",
          "--parallel",
          "1",
        ],
        {
          env: clone.env,
          path: (f) => `${f.bin}:${process.env.PATH ?? ""}`,
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.data).toMatchObject({ runs: 4, passed: 4 });
      const started = await fake.started();
      const trees = started.map((run) => worktreeOf(run.shim ?? ""));
      // Runs go repeat by repeat, each ref in the order given.
      expect(new Set(trees).size).toBe(2);
      expect(trees[0]).toBe(trees[2]);
      expect(trees[1]).toBe(trees[3]);
      for (const tree of trees) expect(tree).toContain("agentcli-eval-ref-");
      // Each ref's example runs on the kernel of its own worktree, never the checkout's.
      expect(started.map((run) => run.kernel)).toEqual(
        trees.map((tree) => join(tree, "packages/agentcli")),
      );
      // The example at WITHOUT_REMOVE has no `remove` command; HEAD's has.
      expect((await fake.probed()).map((p) => p.removeExit)).toEqual([2, 0, 2, 0]);
      // The prompt and fixture are the checkout's whatever the ref; WITHOUT_REMOVE has no eval package at all.
      const fixture = await readFile(FIXTURE, "utf8");
      for (const run of started) {
        expect(run.argv.at(-1)).toBe(PROMPT);
        expect(run.store).toBe(fixture);
      }
      expect(report).toContain(
        `- Refs: ${WITHOUT_REMOVE} (${git("rev-parse", WITHOUT_REMOVE)}), HEAD (${git("rev-parse", "HEAD")})`,
      );
      expect(report).toMatch(
        new RegExp(
          `\\| 2 \\| ${WITHOUT_REMOVE} \\| without-skill \\| 2/2 \\|.*\\n\\| 2 \\| HEAD \\| without-skill \\| 2/2 \\|`,
        ),
      );
      expect(report).toContain(`| 2 | without-skill | HEAD vs ${WITHOUT_REMOVE} | calls |`);
      expect(basename((result.data as { report: string }).report)).toMatch(
        new RegExp(`^\\d{4}-\\d{2}-\\d{2}-${WITHOUT_REMOVE}-HEAD\\.md$`),
      );
      for (const tree of trees) expect(existsSync(dirname(tree))).toBe(false);
      expect(await clone.leftovers()).toEqual([]);
    });
  },
  TEST_TIMEOUT_MS,
);

const realPnpm = execFileSync("/usr/bin/which", ["pnpm"], { encoding: "utf8" }).trim();

/** A `pnpm` first on PATH that runs `script` for the nth install, after writing `<dir>/install-<n>`; the others go to the real one. */
async function fakePnpm(nth: number, script: string): Promise<{ bin: string; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), "fake-pnpm-"));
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

const pathWith = (...bins: string[]) => [...bins, process.env.PATH ?? ""].join(":");

const SLOW_REMOVE_S = 5;
const realGit = execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim();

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
  "a ref whose install fails stops the batch with REF_BUILD_FAILED naming it, before any run, and every worktree is removed",
  async () => {
    await withClone(async (clone) => {
      const pnpm = await fakePnpm(2, 'echo "lockfile does not match" >&2; exit 1');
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
          "--ref",
          WITHOUT_REMOVE,
          "--runs",
          "2",
        ],
        {
          env: clone.env,
          path: (f) => pathWith(f.bin, pnpm.bin),
        },
      );
      expect(result.error?.code).toBe("REF_BUILD_FAILED");
      expect(result.error?.message).toContain(WITHOUT_REMOVE);
      expect(result.error?.details).toMatchObject({
        ref: WITHOUT_REMOVE,
        output: expect.stringContaining("lockfile does not match"),
      });
      expect(await fake.started()).toEqual([]);
      expect(await clone.leftovers()).toEqual([]);
    });
  },
  TEST_TIMEOUT_MS,
);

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

const deadPid = (): number => {
  const { pid } = spawnSync("/usr/bin/true");
  if (pid === undefined) throw new Error("/usr/bin/true did not start");
  return pid;
};

test(
  "a --ref run first removes the worktrees a dead batch left in TMPDIR, folder and git's entry, and keeps a live batch's or an unowned one",
  async () => {
    await withClone(async (clone) => {
      const tmp = clone.env.TMPDIR ?? "";
      const worktree = async (name: string, owner: number | null) => {
        const folder = join(tmp, `${WORKTREE_PREFIX}${name}`);
        execFileSync(
          "git",
          ["worktree", "add", "--quiet", "--detach", join(folder, "tree"), "HEAD"],
          { cwd: clone.repo },
        );
        if (owner !== null) await writeFile(join(folder, "owner"), `${owner}\n`);
        return folder;
      };
      const dead = await worktree("dead", deadPid());
      const live = await worktree("live", process.pid);
      const unowned = await worktree("unowned", null);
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
      const left = await clone.leftovers();
      expect(left.filter((path) => path.includes(`${WORKTREE_PREFIX}dead`))).toEqual([]);
      expect(left).toHaveLength(4);
    });
  },
  TEST_TIMEOUT_MS,
);

test(
  "a ref without the example's Skill plans and runs the without-skill mode only, and the report says so rather than failing it",
  async () => {
    await withClone(async (clone) => {
      const noSkill = await clone.commit(withoutSkill);
      const env = { ...(await toolsEnv(process.env.PATH ?? "")), ...clone.env };
      const dry = await cli.run(
        ["run", "--task", "2", "--repeats", "2", "--ref", "HEAD~1", "--ref", noSkill, "--dry-run"],
        { env },
      );
      expect(dry.data).toMatchObject({
        refs: [
          { name: "HEAD~1", skill: true },
          { name: noSkill, skill: false },
        ],
        modes: ["with-skill", "without-skill"],
        runs: 6,
      });
      const { fake, result, report } = await batch(
        ["pass"],
        ["--task", "2", "--repeats", "1", "--ref", noSkill, "--runs", "1"],
        {
          env: clone.env,
          path: (f) => `${f.bin}:${process.env.PATH ?? ""}`,
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.data).toMatchObject({ runs: 1, passed: 1, errors: 0 });
      expect((await fake.started()).map((run) => run.skill)).toEqual([null]);
      expect(report).toContain(`- Refs: ${noSkill} (${noSkill}; no Skill: without-skill only)`);
      expect(report).toContain(`| 2 | ${noSkill} | without-skill | 1/1 | 0 |`);
      expect(report).not.toContain("with-skill |");
      expect(await clone.leftovers()).toEqual([]);
    });
  },
  TEST_TIMEOUT_MS,
);

test(
  "--mode with-skill on refs none of which has the Skill fails NO_SKILL before anything is built",
  async () => {
    await withClone(async (clone) => {
      const noSkill = await clone.commit(withoutSkill);
      const env = { ...(await toolsEnv(await gitOnly())), ...clone.env };
      const argv = [
        "run",
        "--task",
        "2",
        "--mode",
        "with-skill",
        "--repeats",
        "1",
        "--ref",
        noSkill,
      ];
      for (const extra of [["--dry-run"], ["--runs", "0"]]) {
        const r = await cli.run([...argv, ...extra], { env });
        expect(r.exitCode).toBe(2);
        expect(r.error?.code).toBe("NO_SKILL");
      }
      expect(await clone.leftovers()).toEqual([]);
    });
  },
  TEST_TIMEOUT_MS,
);

const NOTES_SUITE = fileURLToPath(new URL("./fixtures/notes/eval.ts", import.meta.url));
const NOTES = "packages/eval/test/fixtures/notes";

test(
  "each ref's CLI is read from its own package.json: a ref that moved its entry point and added a Skill runs both",
  async () => {
    await withClone(async (clone) => {
      const moved = await clone.commit(async (tree) => {
        const dir = join(tree, NOTES);
        await rename(join(dir, "notes.ts"), join(dir, "main.ts"));
        await mkdir(join(dir, "skills/notes"), { recursive: true });
        await writeFile(
          join(dir, "skills/notes/SKILL.md"),
          "---\nname: notes\ndescription: Notes.\n---\n",
        );
        const manifest = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
        await writeFile(
          join(dir, "package.json"),
          JSON.stringify({
            ...manifest,
            bin: { notes: "./main.ts" },
            agentcli: { skills: ["skills/notes"] },
          }),
        );
      });
      const argv = [
        "--suite",
        NOTES_SUITE,
        "--task",
        "1",
        "--mode",
        "with-skill",
        "--repeats",
        "1",
        "--ref",
        moved,
      ];
      const env = { ...(await toolsEnv(process.env.PATH ?? "")), ...clone.env };
      const dry = await cli.run(["run", ...argv, "--dry-run"], { env });
      expect(dry.error).toBeUndefined();
      expect(dry.data).toMatchObject({
        refs: [
          {
            name: moved,
            skill: true,
            cli: { cli: "notes", entry: "main.ts", skills: ["skills/notes"] },
          },
        ],
        runs: 1,
      });
      const { fake, result } = await batch(["notesAdd"], [...argv, "--runs", "1"], {
        env: clone.env,
        path: (f) => `${f.bin}:${process.env.PATH ?? ""}`,
      });
      expect(result.error).toBeUndefined();
      expect(result.data).toMatchObject({ runs: 1, passed: 1 });
      const [run] = await fake.started();
      expect(run?.shim).toMatch(new RegExp(`agentcli-eval-ref-[^']*/tree/${NOTES}/main\\.ts'`));
      expect(run?.installed).toEqual(["notes"]);
      expect(await clone.leftovers()).toEqual([]);
    });
  },
  TEST_TIMEOUT_MS,
);

test(
  "a ref with no run in the chosen modes is never built, so its broken lockfile cannot stop the others",
  async () => {
    await withClone(async (clone) => {
      const withSkill = await clone.commit(async () => {});
      const broken = await clone.commit(async (tree) => {
        await withoutSkill(tree);
        await writeFile(join(tree, "pnpm-lock.yaml"), "not: [a lockfile\n");
      });
      const pnpm = await fakePnpm(0, ":");
      const { fake, result, report } = await batch(
        ["pass"],
        [
          "--task",
          "2",
          "--mode",
          "with-skill",
          "--repeats",
          "1",
          "--ref",
          withSkill,
          "--ref",
          broken,
          "--runs",
          "1",
        ],
        {
          env: clone.env,
          path: (f) => pathWith(f.bin, pnpm.bin),
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.data).toMatchObject({ runs: 1, passed: 1 });
      expect(
        (await fake.started()).map((run) => Object.keys(run.skill ?? {}).includes("SKILL.md")),
      ).toEqual([true]);
      expect((await readdir(pnpm.dir)).filter((name) => name.startsWith("install-"))).toEqual([
        "install-1",
      ]);
      expect(report).toContain(`${broken} (${broken}; no Skill: without-skill only)`);
      expect(report).toContain(`no verdict: ${broken} has no with-skill runs`);
      expect(await clone.leftovers()).toEqual([]);
    });
  },
  TEST_TIMEOUT_MS,
);

test(
  "a ref declaring two Skills whose folder names match ignoring case fails REF_UNSUPPORTED, dry run included",
  async () => {
    await withClone(async (clone) => {
      const twins = await clone.commit(async (tree) => {
        const manifest = join(tree, "examples/todo/package.json");
        const json = JSON.parse(await readFile(manifest, "utf8"));
        await writeFile(
          manifest,
          JSON.stringify({
            ...json,
            agentcli: { ...json.agentcli, skills: ["skills/todo", "more/Todo"] },
          }),
        );
        await mkdir(join(tree, "examples/todo/more/Todo"), { recursive: true });
        await writeFile(join(tree, "examples/todo/more/Todo/SKILL.md"), "---\nname: Todo\n---\n");
      });
      const env = { ...(await toolsEnv(process.env.PATH ?? "")), ...clone.env };
      const r = await cli.run(["run", "--task", "2", "--ref", twins, "--dry-run"], { env });
      expect(r.exitCode).toBe(2);
      expect(r.error?.code).toBe("REF_UNSUPPORTED");
      expect(r.error?.message).toContain('share the name "todo"');
    });
  },
  TEST_TIMEOUT_MS,
);

test(
  "a ref whose Skill or docs reach outside its example fails REF_UNSUPPORTED before any run, and its worktree is removed",
  async () => {
    await withClone(async (clone) => {
      const outside = await clone.commit(async (tree) => {
        const manifest = join(tree, "examples/todo/package.json");
        const json = JSON.parse(await readFile(manifest, "utf8"));
        await writeFile(
          manifest,
          JSON.stringify({ ...json, agentcli: { ...json.agentcli, docs: "../outside" } }),
        );
        await mkdir(join(tree, "examples/outside"));
        await writeFile(join(tree, "examples/outside/secret.md"), "secret\n");
      });
      const { fake, result } = await batch(
        ["pass"],
        ["--task", "2", "--mode", "with-skill", "--repeats", "1", "--ref", outside, "--runs", "1"],
        {
          env: clone.env,
          path: (f) => `${f.bin}:${process.env.PATH ?? ""}`,
        },
      );
      expect(result.exitCode).toBe(2);
      expect(result.error?.code).toBe("REF_UNSUPPORTED");
      expect(result.error?.message).toContain(outside);
      expect(result.error?.message).toContain('docs folder "../outside"');
      expect(await fake.started()).toEqual([]);
      expect(await clone.leftovers()).toEqual([]);
    });
  },
  TEST_TIMEOUT_MS,
);
