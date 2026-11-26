import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix, resolve, sep } from "node:path";

import { skillFileProblem } from "@duyquangnvx/agentcli/setup";
import { z } from "zod";

import { findOnPath, killTree } from "./claude.ts";
import { type CliManifest, manifestOf } from "./suite.ts";

const KERNEL_PACKAGE = "node_modules/@duyquangnvx/agentcli";
const WORKTREE_PREFIX = "agentcli-eval-ref-";
const OWNER_FILE = "owner";
const MAX_PID = 2 ** 31 - 1;
const OwnerPid = z
  .string()
  .trim()
  .regex(/^[1-9][0-9]*$/)
  .transform(Number)
  .refine((pid) => pid <= MAX_PID);
const GIT_TIMEOUT_MS = 60_000;
const INSTALL_TIMEOUT_MS = 600_000;
const OUTPUT_TAIL_LINES = 20;
const MAX_OUTPUT_CHARS = 1024 * 1024;
const REGULAR_FILE_MODES = new Set(["100644", "100755"]);
const SYMLINK_MODE = "120000";
// No hook of the repo runs on checkout; a hooks path that is not a folder holds none.
const GIT_NO_HOOKS = ["-c", "core.hooksPath=/dev/null"];
// Lifecycle scripts and .pnpmfile.cjs are skipped: the root `prepare` would run `lefthook install` on the shared
// .git, and the example runs from source, so nothing needs a build.
const INSTALL_ARGS = ["install", "--frozen-lockfile", "--ignore-scripts", "--ignore-pnpmfile"];

type Tools = Readonly<{
  git: string;
  repo: string;
  env: Readonly<Record<string, string>>;
}>;

interface Ran {
  readonly code: number | null;
  readonly output: string;
}

interface ExecOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly timeout: number;
  readonly signal?: AbortSignal | undefined;
}

/**
 * Runs `file` in a process group of its own. On abort or timeout the whole tree is killed and awaited, so nothing it
 * started outlives the call; a stopped call resolves with code null.
 */
function exec(file: string, args: readonly string[], options: ExecOptions): Promise<Ran> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let output = "";
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-MAX_OUTPUT_CHARS);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    let killing: Promise<void> | null = null;
    const stop = () => {
      if (killing === null && child.pid !== undefined) killing = killTree(child.pid);
    };
    const timer = setTimeout(stop, options.timeout);
    options.signal?.addEventListener("abort", stop, { once: true });
    if (options.signal?.aborted) stop();
    const done = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", stop);
    };
    child.on("error", (error) => {
      done();
      reject(error);
    });
    child.on("close", (code) => {
      done();
      (killing ?? Promise.resolve()).then(
        () => resolvePromise({ code: killing === null ? code : null, output }),
        reject,
      );
    });
  });
}

const git = (tools: Tools, args: readonly string[], signal?: AbortSignal) =>
  exec(tools.git, [...GIT_NO_HOOKS, ...args], {
    cwd: tools.repo,
    env: tools.env,
    timeout: GIT_TIMEOUT_MS,
    signal,
  });

const tail = (ran: Ran): string =>
  ran.output.trim().split("\n").slice(-OUTPUT_TAIL_LINES).join("\n");

export interface ToolEnv {
  readonly PATH: string;
  readonly HOME?: string | undefined;
}

const toolEnvOf = (env: ToolEnv): Record<string, string> => ({
  PATH: env.PATH,
  ...(env.HOME === undefined ? {} : { HOME: env.HOME }),
});

async function findGit(env: ToolEnv, repo: string): Promise<Tools | null> {
  const found = await findOnPath("git", env.PATH);
  return found === null ? null : { git: found, repo, env: toolEnvOf(env) };
}

export interface Variant {
  readonly name: string;
  readonly commit: string;
  readonly skill: boolean;
  /** The CLI as the ref's own `package.json` declares it. */
  readonly cli: CliManifest;
}

type Resolved =
  | {
      readonly kind: "ok";
      readonly commit: string;
      readonly skill: boolean;
      readonly cli: CliManifest;
    }
  | { readonly kind: "unknown" }
  | { readonly kind: "unsupported"; readonly reason: string };

type ManifestAt =
  | { readonly kind: "ok"; readonly manifest: CliManifest }
  | { readonly kind: "unsupported"; readonly reason: string };

/** Reads the CLI's `package.json` at `commit`, from the package folder `rel` of the repo. */
async function manifestAt(tools: Tools, commit: string, rel: string): Promise<ManifestAt> {
  const path = posix.join(rel, "package.json");
  const shown = await git(tools, ["show", `${commit}:${path}`]);
  if (shown.code !== 0) {
    return { kind: "unsupported", reason: `it has no ${path}, so it predates the CLI's package` };
  }
  let json: unknown;
  try {
    json = JSON.parse(shown.output);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { kind: "unsupported", reason: `its ${path} is not JSON` };
  }
  const read = manifestOf(json);
  return read.kind === "ok"
    ? read
    : { kind: "unsupported", reason: `its ${path}: ${read.problem}` };
}

async function resolveRef(tools: Tools, ref: string, rel: string): Promise<Resolved> {
  const parsed = await git(tools, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  const commit = parsed.output.trim();
  if (parsed.code !== 0 || !/^[0-9a-f]+$/.test(commit)) return { kind: "unknown" };
  const read = await manifestAt(tools, commit, rel);
  if (read.kind === "unsupported") return read;
  const cli = read.manifest;
  const entryPath = posix.join(rel, cli.entry);
  const entry = await regularFile(tools, commit, entryPath);
  if (entry.kind === "missing") {
    return { kind: "unsupported", reason: `it has no ${entryPath}, its bin entry` };
  }
  if (entry.kind === "other") {
    return {
      kind: "unsupported",
      reason: `its ${entryPath} is not a regular file (mode ${entry.mode})`,
    };
  }
  for (const folder of cli.skills) {
    const found = await regularFile(tools, commit, posix.join(rel, folder, "SKILL.md"));
    const kind = found.kind === "other" && found.mode === SYMLINK_MODE ? "link" : found.kind;
    const problem = skillFileProblem(folder, kind);
    if (problem !== null) return { kind: "unsupported", reason: problem.replace(/\.$/, "") };
  }
  return { kind: "ok", commit, skill: cli.skills.length > 0, cli };
}

type Entry = Readonly<{ kind: "file" | "other" | "missing"; mode: string }>;

async function regularFile(tools: Tools, commit: string, path: string): Promise<Entry> {
  const entry = await git(tools, ["ls-tree", commit, "--", path]);
  const [mode = "", type] = entry.output.trim().split(/\s+/);
  if (entry.code !== 0 || mode === "") return { kind: "missing", mode };
  return {
    kind: type === "blob" && REGULAR_FILE_MODES.has(mode) ? "file" : "other",
    mode,
  };
}

export type RefsResolved =
  | { readonly kind: "ok"; readonly variants: readonly Variant[] }
  | { readonly kind: "duplicate"; readonly ref: string }
  | { readonly kind: "unknown"; readonly ref: string }
  | { readonly kind: "unsupported"; readonly ref: string; readonly reason: string }
  | { readonly kind: "no-git" };

export async function resolveRefs(
  env: ToolEnv,
  repo: string,
  refs: readonly string[],
  rel: string,
): Promise<RefsResolved> {
  const twice = refs.find((ref, i) => refs.indexOf(ref) !== i);
  if (twice !== undefined) return { kind: "duplicate", ref: twice };
  const tools = await findGit(env, repo);
  if (tools === null) return { kind: "no-git" };
  const resolved = await Promise.all(refs.map((ref) => resolveRef(tools, ref, rel)));
  const variants: Variant[] = [];
  for (const [i, ref] of refs.entries()) {
    const found = resolved[i];
    if (found?.kind === "unsupported") return { kind: "unsupported", ref, reason: found.reason };
    if (found?.kind !== "ok") return { kind: "unknown", ref };
    variants.push({ name: ref, commit: found.commit, skill: found.skill, cli: found.cli });
  }
  return { kind: "ok", variants };
}

export type Builder =
  | { readonly kind: "none" }
  | { readonly kind: "ok"; readonly tools: Tools; readonly pnpm: string };

export async function findBuilder(
  env: ToolEnv,
  repo: string,
  variants: readonly Variant[],
): Promise<Builder | { readonly kind: "missing"; readonly tool: string }> {
  if (variants.length === 0) return { kind: "none" };
  const tools = await findGit(env, repo);
  if (tools === null) return { kind: "missing", tool: "git" };
  const pnpm = await findOnPath("pnpm", env.PATH);
  return pnpm === null ? { kind: "missing", tool: "pnpm" } : { kind: "ok", tools, pnpm };
}

export interface Worktree {
  readonly folder: string;
  readonly tree: string;
}

type Step = Readonly<{ ok: true }> | Readonly<{ ok: false; step: string; output: string }>;

async function newWorktree(tempBase: string): Promise<Worktree> {
  const folder = await realpath(await mkdtemp(join(tempBase, WORKTREE_PREFIX)));
  await writeFile(join(folder, OWNER_FILE), `${process.pid}\n`);
  return { folder, tree: join(folder, "tree") };
}

const inside = (path: string, folder: string): boolean => path.startsWith(folder + sep);

const MISSING = new Set(["ENOENT", "ENOTDIR"]);

function ifMissing<T>(fallback: T): (error: unknown) => T {
  return (error) => {
    if (error instanceof Error && "code" in error && MISSING.has(String(error.code)))
      return fallback;
    throw error;
  };
}

const realOrNull = (path: string): Promise<string | null> => realpath(path).catch(ifMissing(null));

async function kernelOf(tree: string, example: string): Promise<string | null> {
  for (let dir = dirname(example); inside(dir, tree) || dir === tree; dir = dirname(dir)) {
    const found = await realOrNull(join(dir, KERNEL_PACKAGE));
    if (found !== null) return found;
  }
  return null;
}

async function checkBuilt(worktree: Worktree, entry: string): Promise<Step> {
  const example = join(worktree.tree, entry);
  const realExample = await realOrNull(example);
  if (realExample === null || !inside(realExample, worktree.tree)) {
    return {
      ok: false,
      step: "checking the example",
      output: `${entry} resolves to ${realExample ?? "nothing"}, outside the worktree`,
    };
  }
  const kernel = await kernelOf(worktree.tree, realExample);
  if (kernel === null || !inside(kernel, worktree.tree)) {
    return {
      ok: false,
      step: "checking the kernel",
      output: `the example's @duyquangnvx/agentcli resolves to ${kernel ?? "nothing"}, outside the worktree`,
    };
  }
  return { ok: true };
}

async function buildWorktree(
  builder: Extract<Builder, { kind: "ok" }>,
  worktree: Worktree,
  commit: string,
  signal: AbortSignal,
  entry: string,
): Promise<Step> {
  const { tools, pnpm } = builder;
  const added = await git(tools, ["worktree", "add", "--detach", worktree.tree, commit], signal);
  if (added.code !== 0) return { ok: false, step: "git worktree add", output: tail(added) };
  const install = await exec(pnpm, INSTALL_ARGS, {
    cwd: worktree.tree,
    env: tools.env,
    timeout: INSTALL_TIMEOUT_MS,
    signal,
  });
  if (install.code !== 0) {
    return { ok: false, step: `pnpm ${INSTALL_ARGS.join(" ")}`, output: tail(install) };
  }
  return checkBuilt(worktree, entry);
}

export type RefsBuilt =
  | { readonly kind: "built"; readonly trees: ReadonlyMap<string, string> }
  | {
      readonly kind: "failed";
      readonly ref: string;
      readonly step: string;
      readonly output: string;
    }
  | { readonly kind: "cancelled" };

/** Builds each ref's worktree in turn, handing each to `keep` before anything in it can fail. */
export async function buildRefs(
  builder: Builder,
  variants: readonly Variant[],
  tempBase: string,
  signal: AbortSignal,
  keep: (worktree: Worktree) => void,
  log: (message: string) => void,
  rel: string,
): Promise<RefsBuilt> {
  const trees = new Map<string, string>();
  if (builder.kind === "none") return { kind: "built", trees };
  for (const ref of variants) {
    if (signal.aborted) return { kind: "cancelled" };
    const worktree = await newWorktree(tempBase);
    keep(worktree);
    log(`building ${ref.name} (${ref.commit}) in ${worktree.tree}`);
    const entry = join(rel, ref.cli.entry);
    const built = await buildWorktree(builder, worktree, ref.commit, signal, entry);
    if (signal.aborted) return { kind: "cancelled" };
    if (!built.ok) return { kind: "failed", ref: ref.name, ...built };
    trees.set(ref.name, worktree.tree);
  }
  return { kind: "built", trees };
}

const UNREADABLE = new Set(["ENOENT", "ENOTDIR", "EISDIR", "EACCES", "EPERM"]);

async function ownerOf(folder: string): Promise<number | null> {
  let text: string;
  try {
    text = await readFile(join(folder, OWNER_FILE), "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && UNREADABLE.has(String(error.code)))
      return null;
    throw error;
  }
  const parsed = OwnerPid.safeParse(text);
  return parsed.success ? parsed.data : null;
}

function mayBeAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH");
  }
}

async function leftByDeadBatch(folder: string): Promise<boolean> {
  const owner = await ownerOf(folder);
  return owner !== null && !mayBeAlive(owner);
}

/**
 * Removes the worktree folders in `tempBase` whose owning process has died, then prunes git's entries whose folder
 * is gone. A folder with no readable owner, or one whose owner cannot be checked, is kept, since its batch may still
 * be running; once `signal` aborts the prune is skipped or stopped, left to the next run.
 */
export async function sweepWorktrees(
  builder: Builder,
  tempBase: string,
  log: (message: string) => void,
  signal: AbortSignal,
): Promise<void> {
  if (builder.kind === "none") return;
  const folders = (await readdir(tempBase))
    .filter((name) => name.startsWith(WORKTREE_PREFIX))
    .map((name) => join(tempBase, name));
  await Promise.all(
    folders.map(async (folder) => {
      if (await leftByDeadBatch(folder)) await rm(folder, { recursive: true, force: true });
    }),
  );
  if (signal.aborted) return;
  const pruned = await git(builder.tools, ["worktree", "prune"], signal);
  if (!signal.aborted && pruned.code !== 0) {
    log(`git worktree prune exited ${pruned.code ?? "by a signal"}: ${tail(pruned)}`);
  }
}

async function adminDirsOf(tools: Tools, tree: string): Promise<string[]> {
  const common = await git(tools, ["rev-parse", "--git-common-dir"]);
  if (common.code !== 0) return [];
  const worktrees = join(resolve(tools.repo, common.output.trim()), "worktrees");
  const names = await readdir(worktrees).catch(ifMissing<string[]>([]));
  const ours = join(tree, ".git");
  const matches = await Promise.all(
    names.map(async (name) => {
      const gitdir = await readFile(join(worktrees, name, "gitdir"), "utf8").catch(ifMissing(""));
      return gitdir.trim() === ours ? [join(worktrees, name)] : [];
    }),
  );
  return matches.flat();
}

async function registered(tools: Tools, tree: string): Promise<boolean> {
  const list = await git(tools, ["worktree", "list", "--porcelain"]);
  return list.output.split("\n").includes(`worktree ${tree}`);
}

/**
 * Removes each of the batch's worktrees by its own path, never pruning the repo's others, and returns what could not
 * be cleaned.
 */
export async function removeWorktrees(
  builder: Builder,
  worktrees: readonly Worktree[],
): Promise<string[]> {
  if (builder.kind === "none") return [];
  const { tools } = builder;
  const left: string[] = [];
  for (const worktree of worktrees) {
    if (existsSync(worktree.tree)) {
      await git(tools, ["worktree", "remove", "--force", "--force", worktree.tree]);
    }
    await rm(worktree.folder, { recursive: true, force: true });
    for (const admin of await adminDirsOf(tools, worktree.tree)) {
      await rm(admin, { recursive: true, force: true });
    }
    if (existsSync(worktree.folder) || (await registered(tools, worktree.tree))) {
      left.push(worktree.tree);
    }
  }
  return left;
}
