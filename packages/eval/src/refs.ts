import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findOnPath } from "./claude.ts";

const CHECKOUT = fileURLToPath(new URL("../../..", import.meta.url));
export const EXAMPLE_PATH = "examples/todo/todo.ts";
const WORKTREE_PREFIX = "agentcli-eval-ref-";
const GIT_TIMEOUT_MS = 60_000;
const INSTALL_TIMEOUT_MS = 600_000;
const OUTPUT_TAIL_LINES = 20;
// Lifecycle scripts are skipped: the root `prepare` would run `lefthook install` on the shared .git, and the example runs from source.
const INSTALL_ARGS = ["install", "--frozen-lockfile", "--ignore-scripts"];
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export type Tools = Readonly<{ git: string; env: Readonly<Record<string, string>> }>;

interface Ran {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function exec(
  file: string,
  args: readonly string[],
  options: {
    cwd: string;
    env: Readonly<Record<string, string>>;
    timeout: number;
    signal?: AbortSignal;
  },
): Promise<Ran> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { ...options, encoding: "utf8", maxBuffer: MAX_OUTPUT_BYTES },
      (error, stdout, stderr) => {
        if (error === null) return resolve({ code: 0, stdout, stderr });
        if (options.signal?.aborted) return reject(error);
        if (typeof error.code === "number") return resolve({ code: error.code, stdout, stderr });
        if (error.killed) return resolve({ code: null, stdout, stderr });
        reject(error);
      },
    );
  });
}

const git = (tools: Tools, args: readonly string[], signal?: AbortSignal) =>
  exec(tools.git, args, { cwd: CHECKOUT, env: tools.env, timeout: GIT_TIMEOUT_MS, signal });

type Resolved =
  | { readonly kind: "ok"; readonly commit: string }
  | { readonly kind: "unknown" }
  | { readonly kind: "pre-rewrite" };

async function resolveRef(tools: Tools, ref: string): Promise<Resolved> {
  const parsed = await git(tools, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  const commit = parsed.stdout.trim();
  if (parsed.code !== 0 || commit === "") return { kind: "unknown" };
  const example = await git(tools, ["cat-file", "-e", `${commit}:${EXAMPLE_PATH}`]);
  return example.code === 0 ? { kind: "ok", commit } : { kind: "pre-rewrite" };
}

export type RefsResolved =
  | { readonly kind: "ok"; readonly variants: readonly Variant[] }
  | { readonly kind: "duplicate"; readonly ref: string }
  | { readonly kind: "unknown"; readonly ref: string }
  | { readonly kind: "pre-rewrite"; readonly ref: string }
  | { readonly kind: "no-git" };

export async function resolveRefs(env: ToolEnv, refs: readonly string[]): Promise<RefsResolved> {
  const twice = refs.find((ref, i) => refs.indexOf(ref) !== i);
  if (twice !== undefined) return { kind: "duplicate", ref: twice };
  const tools = await findGit(env);
  if (tools === null) return { kind: "no-git" };
  const resolved = await Promise.all(refs.map((ref) => resolveRef(tools, ref)));
  const variants: Variant[] = [];
  for (const [i, ref] of refs.entries()) {
    const found = resolved[i];
    if (found?.kind === "pre-rewrite") return { kind: "pre-rewrite", ref };
    if (found?.kind !== "ok") return { kind: "unknown", ref };
    variants.push({ name: ref, commit: found.commit });
  }
  return { kind: "ok", variants };
}

export interface Worktree {
  readonly folder: string;
  readonly tree: string;
}

type Step = Readonly<{ ok: true }> | Readonly<{ ok: false; step: string; output: string }>;

const tail = (ran: Ran): string =>
  `${ran.stdout}\n${ran.stderr}`.trim().split("\n").slice(-OUTPUT_TAIL_LINES).join("\n");

async function newWorktree(tempBase: string): Promise<Worktree> {
  const folder = await realpath(await mkdtemp(join(tempBase, WORKTREE_PREFIX)));
  return { folder, tree: join(folder, "tree") };
}

async function buildWorktree(
  tools: Tools,
  pnpm: string,
  worktree: Worktree,
  commit: string,
  signal: AbortSignal,
): Promise<Step> {
  const added = await git(tools, ["worktree", "add", "--detach", worktree.tree, commit], signal);
  if (added.code !== 0) return { ok: false, step: "git worktree add", output: tail(added) };
  const install = await exec(pnpm, INSTALL_ARGS, {
    cwd: worktree.tree,
    env: tools.env,
    timeout: INSTALL_TIMEOUT_MS,
    signal,
  });
  if (install.code !== 0)
    return { ok: false, step: `pnpm ${INSTALL_ARGS.join(" ")}`, output: tail(install) };
  return { ok: true };
}

export interface ToolEnv {
  readonly PATH: string;
  readonly HOME?: string | undefined;
}

const toolEnvOf = (env: ToolEnv): Record<string, string> => ({
  PATH: env.PATH,
  ...(env.HOME === undefined ? {} : { HOME: env.HOME }),
});

async function findGit(env: ToolEnv): Promise<Tools | null> {
  const found = await findOnPath("git", env.PATH);
  return found === null ? null : { git: found, env: toolEnvOf(env) };
}

export type Builder =
  | { readonly kind: "none" }
  | { readonly kind: "ok"; readonly tools: Tools; readonly pnpm: string };

export async function findBuilder(
  env: ToolEnv,
  variants: readonly Variant[],
): Promise<Builder | { readonly kind: "missing"; readonly tool: string }> {
  if (variants.length === 0) return { kind: "none" };
  const tools = await findGit(env);
  if (tools === null) return { kind: "missing", tool: "git" };
  const pnpm = await findOnPath("pnpm", env.PATH);
  return pnpm === null ? { kind: "missing", tool: "pnpm" } : { kind: "ok", tools, pnpm };
}

export interface Variant {
  readonly name: string;
  readonly commit: string;
}

export type RefsBuilt =
  | { readonly kind: "built"; readonly examples: ReadonlyMap<string, string> }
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
): Promise<RefsBuilt> {
  const examples = new Map<string, string>();
  if (builder.kind === "none") return { kind: "built", examples };
  for (const ref of variants) {
    if (signal.aborted) return { kind: "cancelled" };
    const worktree = await newWorktree(tempBase);
    keep(worktree);
    log(`building ${ref.name} (${ref.commit}) in ${worktree.tree}`);
    let built: Step;
    try {
      built = await buildWorktree(builder.tools, builder.pnpm, worktree, ref.commit, signal);
    } catch (error) {
      if (signal.aborted) return { kind: "cancelled" };
      throw error;
    }
    if (!built.ok) return { kind: "failed", ref: ref.name, ...built };
    examples.set(ref.name, join(worktree.tree, EXAMPLE_PATH));
  }
  return signal.aborted ? { kind: "cancelled" } : { kind: "built", examples };
}

/** Removes each worktree and its folder, then prunes; returns what `git worktree remove` refused, for the log. */
export async function removeWorktrees(
  builder: Builder,
  worktrees: readonly Worktree[],
): Promise<string[]> {
  if (builder.kind === "none") return [];
  const { tools } = builder;
  const refused: string[] = [];
  for (const worktree of worktrees) {
    if (existsSync(worktree.tree)) {
      const removed = await git(tools, ["worktree", "remove", "--force", "--force", worktree.tree]);
      if (removed.code !== 0) refused.push(`${worktree.tree}: ${tail(removed)}`);
    }
    await rm(worktree.folder, { recursive: true, force: true });
  }
  if (worktrees.length > 0) await git(tools, ["worktree", "prune"]);
  return refused;
}
