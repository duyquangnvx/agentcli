import { readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";

export type Verdict =
  | { readonly passed: true }
  | { readonly passed: false; readonly reason: string };

/** A folder of the run's own, outside the Agent's working directory, where a task keeps the state it scores. */
export interface RunState {
  readonly dir: string;
}

export interface Finished extends RunState {
  /** The Agent's last `ANSWER:` line, without the prefix; null when it gave none. */
  readonly answer: string | null;
}

/** One Bash command the Agent ran, and whether it succeeded: null when no result came. */
export interface ShellCall {
  readonly command: string;
  readonly ran: boolean | null;
}

/** What a run records from its Bash calls beside its score, never scored; null when it has nothing to say. */
export interface Observation {
  readonly label: string;
  readonly observe: (calls: readonly ShellCall[]) => boolean | null;
}

export interface Task {
  readonly id: number;
  readonly prompt: string;
  /** Prepares `dir` before the Agent starts and returns the variables the run's environment gets besides PATH and HOME. */
  readonly setup: (run: RunState) => Promise<Readonly<Record<string, string>>>;
  readonly score: (run: Finished) => Promise<Verdict>;
  readonly observation?: Observation;
}

/** A CLI's own Eval Tasks: what a `--suite` module exports as its default. */
export interface Suite {
  /** The CLI's package folder, absolute: its `package.json` names the CLI in `bin` and its Skills in `agentcli.skills`. */
  readonly packageDir: string;
  readonly tasks: readonly Task[];
}

export interface LoadedSuite {
  readonly path: string;
  readonly packageDir: string;
  /** The CLI's name, which the Agent types. */
  readonly cli: string;
  /** The CLI's entry point, relative to `packageDir`. */
  readonly entry: string;
  /** The CLI's Skill folders, relative to `packageDir`. */
  readonly skills: readonly string[];
  readonly tasks: readonly Task[];
}

const isFunction = (value: unknown): boolean => typeof value === "function";

const TaskSchema = z.object({
  id: z.number().int().positive(),
  prompt: z.string().min(1),
  setup: z.custom<Task["setup"]>(isFunction, "must be a function"),
  score: z.custom<Task["score"]>(isFunction, "must be a function"),
  observation: z
    .object({
      label: z.string().min(1),
      observe: z.custom<Observation["observe"]>(isFunction, "must be a function"),
    })
    .optional(),
});

const SuiteModule = z.object({
  default: z.object({
    packageDir: z.string().refine(isAbsolute, "must be an absolute path"),
    tasks: z
      .array(TaskSchema)
      .min(1)
      .refine((tasks) => new Set(tasks.map((t) => t.id)).size === tasks.length, "repeat an id"),
  }),
});

const Manifest = z.object({
  bin: z.record(z.string(), z.string()).refine((bin) => Object.keys(bin).length === 1, {
    message: "must name exactly one command",
  }),
  agentcli: z.object({ skills: z.array(z.string().min(1)).optional() }).optional(),
});

export type SuiteLoaded =
  | { readonly kind: "ok"; readonly suite: LoadedSuite }
  | { readonly kind: "invalid"; readonly problem: string };

const invalid = (problem: string): SuiteLoaded => ({ kind: "invalid", problem });

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Imports the suite module at `path` and reads its CLI's `package.json`, checking both. */
export async function loadSuite(path: string): Promise<SuiteLoaded> {
  const absolute = resolve(path);
  let module: unknown;
  try {
    module = await import(pathToFileURL(absolute).href);
  } catch (error) {
    return invalid(`it cannot be imported: ${messageOf(error)}`);
  }
  const exported = SuiteModule.safeParse(module);
  if (!exported.success) return invalid(z.prettifyError(exported.error));
  const { packageDir, tasks } = exported.data.default;
  let manifest: unknown;
  try {
    manifest = JSON.parse(await readFile(join(packageDir, "package.json"), "utf8"));
  } catch (error) {
    return invalid(`its packageDir's package.json cannot be read: ${messageOf(error)}`);
  }
  const declared = Manifest.safeParse(manifest);
  if (!declared.success) {
    return invalid(`its packageDir's package.json: ${z.prettifyError(declared.error)}`);
  }
  const [[cli, entry] = ["", ""]] = Object.entries(declared.data.bin);
  return {
    kind: "ok",
    suite: {
      path: absolute,
      packageDir,
      cli,
      entry,
      skills: declared.data.agentcli?.skills ?? [],
      tasks,
    },
  };
}
